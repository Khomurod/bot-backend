'use strict';

/**
 * Recruiter Assistant: a decision the worker reports, checked, recorded once
 * and — when the owner should hear about it — sent to the owner privately.
 * docs/architecture/recruiter-assistant.md.
 *
 * The worker is our own code, but what it reports carries text recruiters
 * wrote, so every field is checked and clipped here and nothing unknown is
 * kept. The mode recorded is the hub's own setting, not the worker's word.
 * A retried report (same `eventKey`) is recorded and told once.
 */

const settingsStore = require('../../database/recruiterAssistant/settings');
const eventsStore = require('../../database/recruiterAssistant/events');
const approvalsStore = require('../../database/recruiterAssistant/approvals');
const { noticeFor, sendPlan, approvalKeyboard } = require('../../lib/recruiterAssistant/messages');
const { safeSend } = require('../telegramHtml');

const SOURCES = ['chat', 'scan', 'catch_up', 'system'];
const OUTCOMES = ['decided', 'filtered', 'budget_reached', 'error'];
const ACTIONS = ['reply', 'post_hiring', 'ask_owner', 'silent'];
const KEY = /^[A-Za-z0-9:_-]{1,120}$/;
const CHAT_ID = /^-?[1-9]\d{0,18}$/;
const MESSAGE_ID = /^[1-9]\d{0,18}$/;

class WorkerEventError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WorkerEventError';
    this.statusCode = 400;
  }
}

function text(value, max) {
  if (value === null || value === undefined) return null;
  const s = String(value);
  return s.length > max ? s.slice(0, max) : s;
}

function count(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 50_000_000 ? n : 0;
}

/** Stage C: send to / forward to another chat; anything else is dropped. Recipients are re-checked when sent. */
function cleanActions(list) {
  const out = [];
  for (const a of Array.isArray(list) ? list.slice(0, 5) : []) {
    const to = text(a?.to, 64);
    if (!to) continue;
    if (a.type === 'send' && Array.isArray(a.messages) && a.messages.length) {
      out.push({ type: 'send', to, messages: a.messages.slice(0, 3).map((m) => text(m, 500)) });
    } else if (a.type === 'forward' && Array.isArray(a.message_ids)) {
      const ids = a.message_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 20);
      const from = text(a.from_chat, 64);
      if (ids.length && from) out.push({ type: 'forward', to, from_chat: from, message_ids: ids });
    }
  }
  return out;
}

const MODEL_ID = /^[a-z0-9.-]{1,40}$/;

/** One model's part in a decision (migration 0122): which, what it chose, how sure, what it cost. */
function cleanTier(t) {
  if (!t || typeof t !== 'object' || !MODEL_ID.test(String(t.model || ''))) return null;
  const out = { model: String(t.model) };
  if (ACTIONS.includes(t.action)) out.action = t.action;
  if (Number.isInteger(t.confidence) && t.confidence >= 0 && t.confidence <= 100) out.confidence = t.confidence;
  if (Number.isInteger(t.picked) && t.picked >= 0 && t.picked <= 200) out.picked = t.picked;
  const cost = Number(t.costUsd);
  out.costUsd = Number.isFinite(cost) && cost >= 0 && cost <= 100 ? cost : 0;
  if (typeof t.stands === 'boolean') out.stands = t.stands;
  if (typeof t.agrees === 'boolean') out.agrees = t.agrees;
  return out;
}

function cleanDraft(draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return null;
  const out = {};
  if (Array.isArray(draft.messages)) out.messages = draft.messages.slice(0, 5).map((m) => text(m, 500));
  if (MESSAGE_ID.test(String(draft.message_id ?? ''))) out.message_id = Number(draft.message_id);
  if (/^[1-9]\d{0,18}$/.test(String(draft.author_id ?? ''))) out.author_id = String(draft.author_id);
  if (Array.isArray(draft.held_by)) out.held_by = draft.held_by.slice(0, 10).map((h) => text(h, 120));
  // Stage 4: how sure the model said it was (0-100); in mode 'auto' it decides whether to ask.
  if (Number.isInteger(draft.confidence) && draft.confidence >= 0 && draft.confidence <= 100) out.confidence = draft.confidence;
  const actions = cleanActions(draft.actions);
  if (actions.length) out.actions = actions;
  // Migration 0122: the cascade's tiers, and Haiku's recorded-only trial.
  const tiers = Array.isArray(draft.tiers) ? draft.tiers.slice(0, 3).map(cleanTier).filter(Boolean) : [];
  if (tiers.length) out.tiers = tiers;
  const trial = cleanTier(draft.trial);
  if (trial) out.trial = trial;
  return Object.keys(out).length ? out : null;
}

/** @returns {object} the event ready for the store; throws WorkerEventError. */
function validate(body, mode) {
  const b = body || {};
  if (!KEY.test(String(b.eventKey || ''))) throw new WorkerEventError('eventKey');
  if (!SOURCES.includes(b.source)) throw new WorkerEventError('source');
  if (!OUTCOMES.includes(b.outcome)) throw new WorkerEventError('outcome');
  if (b.action !== null && b.action !== undefined && !ACTIONS.includes(b.action)) throw new WorkerEventError('action');
  if (b.chatId !== null && b.chatId !== undefined && !CHAT_ID.test(String(b.chatId))) throw new WorkerEventError('chatId');
  const ids = Array.isArray(b.messageIds) ? b.messageIds.map(String) : [];
  if (ids.length > 300 || ids.some((id) => !MESSAGE_ID.test(id))) throw new WorkerEventError('messageIds');
  const cost = Number(b.costUsd || 0);
  if (!Number.isFinite(cost) || cost < 0 || cost > 100) throw new WorkerEventError('costUsd');
  return {
    eventKey: b.eventKey,
    mode,
    source: b.source,
    chatId: b.chatId === null || b.chatId === undefined ? null : String(b.chatId),
    chatTitle: text(b.chatTitle, 200),
    messageIds: ids,
    outcome: b.outcome,
    action: b.action || null,
    draft: cleanDraft(b.draft),
    reason: text(b.reason, 1000),
    model: text(b.model, 100),
    inputTokens: count(b.inputTokens),
    outputTokens: count(b.outputTokens),
    cacheReadTokens: count(b.cacheReadTokens),
    cacheWriteTokens: count(b.cacheWriteTokens),
    costUsd: cost,
  };
}

/**
 * Send the owner a private message. Never throws.
 * @returns {Promise<object|false>} Telegram's message when it went out, false when not
 */
async function tellOwner(telegram, ownerTelegramId, message, replyMarkup = null) {
  if (!telegram || !ownerTelegramId || !message) return false;
  const extra = { link_preview_options: { is_disabled: true }, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) };
  try {
    const sent = await safeSend(() => telegram.sendMessage(ownerTelegramId, message, extra), { maxAttempts: 3 });
    return sent || true;
  } catch (err) {
    const code = err?.response?.error_code || err?.code || 'error';
    console.warn(`[RA] could not message the owner (${code})`);
    return false;
  }
}

/**
 * Record one reported decision and tell the owner when it is worth telling.
 * @returns {Promise<{inserted: boolean, notified: boolean}>}
 */
async function recordWorkerEvent(body, { telegram } = {}) {
  const settings = await settingsStore.getSettings();
  const event = validate(body, settings.mode);
  const { inserted, event: stored } = await eventsStore.recordEvent(event);
  if (!inserted) return { inserted: false, notified: false };
  const plan = sendPlan(stored, settings.autoMinConfidence);
  const message = noticeFor(stored, { notifyDrafts: settings.notifyDrafts, autoMinConfidence: settings.autoMinConfidence });
  // "Ask me first" (and "auto" when not sure): the draft goes out with ✅ / ✖,
  // and only a draft the owner was actually shown can wait for an answer (a
  // notice that did not arrive leaves it 'recorded', which is never sent).
  const asking = plan === 'ask';
  const sent = message
    ? await tellOwner(telegram, settings.ownerTelegramId, message, asking ? approvalKeyboard(stored.id) : null)
    : false;
  // Stage 4: sure enough → approved now, without ✅, whether or not the notice
  // arrived (sending by itself is what the owner chose). The notice, when it
  // arrived, is updated with what happened.
  if (plan === 'auto') {
    await approvalsStore.approveAutomatically(stored.id, settings.ownerTelegramId, Number.isInteger(sent?.message_id) ? sent.message_id : null);
  }
  if (!sent) return { inserted: true, notified: false };
  await eventsStore.markOwnerNotified(stored.id).catch(() => {});
  if (asking && Number.isInteger(sent.message_id)) {
    await approvalsStore.markAwaiting(stored.id, settings.ownerTelegramId, sent.message_id);
  }
  return { inserted: true, notified: true };
}

module.exports = { WorkerEventError, validate, recordWorkerEvent, tellOwner };
