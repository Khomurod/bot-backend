'use strict';

/**
 * Recruiter Assistant: the owner acts in words on drafts waiting for ✅ (11 December 2026,
 * docs/architecture/recruiter-assistant-talk.md). "send the April draft", "skip all old
 * drafts", "change it to: …, then send".
 *
 * - Only a draft that still waits (`awaiting`) moves, through the same conditional UPDATEs as
 *   a press on its buttons (approvals.js): a draft decided, sent or expired meanwhile is reported
 *   as such and nothing happens to it.
 * - The owner's words count as the owner's ✅ only when they are the owner's message being answered
 *   right now: a message of the conversation (`recruiter_assistant_messages`) written by the owner,
 *   in the Wenze bot (only `owner_telegram_id` reaches it) or on the settings page (super admins
 *   only), and still being worked on. The worker hands its id; nothing else can approve.
 * - A rewritten draft was checked by the guards and the pre-send check in the worker before it gets
 *   here; its notice is rebuilt with the new words.
 */

const settingsStore = require('../../database/recruiterAssistant/settings');
const approvalsStore = require('../../database/recruiterAssistant/approvals');
const messagesStore = require('../../database/recruiterAssistant/messages');
const ownerActsStore = require('../../database/recruiterAssistant/ownerActs');
const { tellOutcome, countTrust } = require('./approvals');

const OPS = ['send', 'skip', 'edit_send'];
const ID = /^[1-9]\d{0,18}$/;
const MAX_IDS = 20;

class OwnerActError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

/** What the owner's chat model may name: the waiting drafts and the messages the app sent. */
async function forContext() {
  const [waitingDrafts, sentByApp] = await Promise.all([ownerActsStore.waiting(20), ownerActsStore.recentSent(30, 48)]);
  return { waitingDrafts, sentByApp };
}

/** The owner's message the worker is answering now, or an error: only it can stand for the owner's ✅. */
async function ownersMessage(id) {
  if (!ID.test(String(id || ''))) throw new OwnerActError('no owner message');
  const m = await messagesStore.getMessage(String(id));
  if (!m || m.role !== 'owner' || m.status !== 'working' || !['bot', 'page'].includes(m.channel)) {
    throw new OwnerActError('not the owner\'s message being answered');
  }
  return m;
}

function cleanMessages(list) {
  return (Array.isArray(list) ? list : []).map((t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 500))
    .filter(Boolean).slice(0, 3);
}

/**
 * POST /drafts from the worker. @returns {Promise<{results: {id, chat, result}[]}>}
 * `result`: approved | skipped | expired | not waiting | not editable
 */
async function draftsFromWorker({ ownerMessageId, op, ids, messages } = {}, { telegram = null } = {}) {
  if (!OPS.includes(op)) throw new OwnerActError('unknown op');
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  if (!list.length || list.length > MAX_IDS || list.some((i) => !ID.test(i))) throw new OwnerActError('invalid ids');
  if (op === 'edit_send' && (list.length !== 1 || !cleanMessages(messages).length)) throw new OwnerActError('one draft and its words');
  await ownersMessage(ownerMessageId);
  const settings = await settingsStore.getSettings({ fresh: true });
  if (op !== 'skip' && (!['ask', 'auto'].includes(settings.mode) || settings.paused)) {
    return { results: list.map((id) => ({ id, chat: null, result: 'not sent: the assistant is not in Ask me first or Auto, or is paused' })) };
  }
  const results = [];
  for (const id of list) {
    const event = await approvalsStore.getEvent(id);
    const chat = event?.chatTitle || null;
    if (!event || event.status !== 'awaiting') {
      results.push({ id, chat, result: event ? `not waiting (${event.status})` : 'not waiting' });
      continue;
    }
    if (op === 'edit_send') {
      const moved = await ownerActsStore.editAndApprove(id, cleanMessages(messages), settings.approvalMinutes);
      results.push({ id, chat, result: moved ? 'approved' : 'not editable' });
      if (moved) await tellOutcome(telegram, await approvalsStore.getEvent(id));
      continue;
    }
    const moved = await approvalsStore.decide(id, op === 'send', settings.approvalMinutes);
    if (!moved) {
      results.push({ id, chat, result: 'not waiting' });
      continue;
    }
    await countTrust(moved);
    await tellOutcome(telegram, moved);
    results.push({ id, chat, result: { approved: 'approved', rejected: 'skipped', expired: 'expired' }[moved.status] || moved.status });
  }
  return { results };
}

module.exports = { OwnerActError, forContext, draftsFromWorker, ownersMessage };
