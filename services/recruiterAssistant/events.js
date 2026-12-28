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
const ownerActsStore = require('../../database/recruiterAssistant/ownerActs');
const uploads = require('./uploads');
const { noticeFor, sendPlan, approvalKeyboard } = require('../../lib/recruiterAssistant/messages');
const trust = require('../../lib/recruiterAssistant/trust');
const trustStore = require('../../database/recruiterAssistant/trust');
const { POST_KEY, driverKey } = require('../../lib/recruiterAssistant/repeats');
const { foldRepeatOpener, isRepeatQuestion } = require('./repeats');
const { supersede } = require('./approvals');
const { safeSend } = require('../telegramHtml');

const SOURCES = ['chat', 'scan', 'catch_up', 'system', 'command'];
const OUTCOMES = ['decided', 'filtered', 'budget_reached', 'error'];
const ACTIONS = ['reply', 'post_hiring', 'ask_owner', 'silent', 'edit_sent', 'delete_sent'];
// 11 December 2026: the owner's word to fix or remove a message the app itself sent (ownerActs.js).
const FIXES = ['edit_sent', 'delete_sent'];
const RELAYS = ['approved', 'not_approved', 'question'];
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
function cleanActions(list, settings = null) {
  const out = [];
  for (const a of Array.isArray(list) ? list.slice(0, 6) : []) {
    const to = text(a?.to, 64);
    if (!to) continue;
    if (a.type === 'add_docs') {
      // Documents for a driver already in HIRING, posted under his post (recruiter-assistant/chat_finish.py):
      // only to the HIRING chat on the page, only from the chat they came in, at most 10.
      const cardId = Number(a.card_id);
      const ids = Array.isArray(a.message_ids) ? a.message_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
      const from = text(a.from_chat, 64);
      if (to === String(settings?.hiringChatId || '') && Number.isInteger(cardId) && cardId > 0 && ids.length
        && ids.length <= 10 && CHAT_ID.test(String(from || ''))) {
        out.push({ type: 'add_docs', to, card_id: cardId, from_chat: from, message_ids: ids, driver: text(a.driver, 90) || '' });
      }
    } else if (a.type === 'add_phone') {
      // A driver's phone into the owner's HIRING card (recruiter-assistant/phones.py): only in the
      // HIRING chat on the page right now, only a US number in one fixed form.
      const cardId = Number(a.card_id);
      if (to === String(settings?.hiringChatId || '') && Number.isInteger(cardId) && cardId > 0
        && /^\(\d{3}\) \d{3}-\d{4}$/.test(String(a.phone || ''))) {
        out.push({ type: 'add_phone', to, card_id: cardId, phone: a.phone, driver: text(a.driver, 90) || '' });
      }
    } else if (a.type === 'send' && Array.isArray(a.messages) && a.messages.length) {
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

// The owner's HIRING caption (recruiter-assistant/hiring.py), checked again here: the only link is the
// recruiter's own profile, and every other line is the fixed template, every line always there (9 December
// 2026: a post without the pay and years lines was "not our template").
const CAPTION = new RegExp([
  '^Company driver - (\\d{1,3} CPM|\\d{1,3}%)\\n\\n',
  "[A-Z][A-Z &#x;0-9'-]{0,120}\\n",
  // "? yrs" when nobody knows the years (11 December 2026): the preview says so.
  '(\\d{1,2}(\\.\\d)?|\\?) yrs of exp\\n\\n',
  '<a href="(https://t\\.me/[A-Za-z][A-Za-z0-9_]{3,31}|tg://user\\?id=\\d{1,18})">3rd party\'s referral</a>$',
].join(''));

/**
 * Migration 0123: a HIRING post the owner commanded. Kept only when it goes to
 * the HIRING chat set on the page right now, from a chat id, with at most 10
 * message ids, and the caption is exactly the template.
 */
function cleanHiring(h, settings) {
  if (!h || typeof h !== 'object') return null;
  const to = String(h.to ?? '');
  const from = String(h.from_chat ?? '');
  if (!CHAT_ID.test(to) || !CHAT_ID.test(from) || to !== String(settings?.hiringChatId || '')) return null;
  const groups = (Array.isArray(h.groups) ? h.groups : [])
    .map((g) => (Array.isArray(g) ? g.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []))
    .filter((g) => g.length);
  const count = groups.reduce((n, g) => n + g.length, 0);
  // 11 December 2026: photos the owner gave it himself (uploads.js): their order in memory, no message ids.
  const upload = cleanUpload(h.upload);
  if (h.upload !== undefined && !upload) return null;
  if (upload ? groups.length : (!groups.length || groups.length > 2 || count > 10)) return null;
  const caption = String(h.caption || '');
  if (!CAPTION.test(caption)) return null;
  const recruiter = h.recruiter && typeof h.recruiter === 'object' ? h.recruiter : {};
  if (!/^[1-9]\d{0,18}$/.test(String(recruiter.id ?? ''))) return null;
  return {
    to,
    toTitle: text(h.toTitle, 200) || '',
    from_chat: from,
    fromTitle: text(h.fromTitle, 200) || '',
    fromUsername: text(h.fromUsername, 64) || '',
    groups,
    caption,
    // What a reader sees, derived from the caption that is sent (never taken on trust): the preview
    // shows exactly this, and the outbox looks for it after a timeout.
    captionText: caption.replace(/<a href="[^"]*">([^<]*)<\/a>/, '$1').replace(/&#x27;/g, "'"),
    // The owner's tag, and his words for the card after it (hiring.py _tag).
    tag: text(h.tag, 520) || '',
    // What the owner should check before ✅ (a CPM above his ceiling, years nobody knows): never a refusal.
    warnings: (Array.isArray(h.warnings) ? h.warnings : []).slice(0, 6).map((w) => text(w, 200)).filter(Boolean),
    recruiter: { id: String(recruiter.id), name: text(recruiter.name, 120) || '', username: text(recruiter.username, 64) || '' },
    driver: text(h.driver, 90) || '',
    ...(upload ? { upload } : {}),
  };
}

const PHOTO_KINDS = ['CDL front', 'CDL back', 'med card'];

/** An upload's id, and the pictures to post in order (each with what it shows), or null. */
function cleanUpload(u) {
  if (!u || typeof u !== 'object' || !uploads.ID.test(String(u.id || ''))) return null;
  const order = (Array.isArray(u.order) ? u.order : []).map(Number);
  const kinds = (Array.isArray(u.kinds) ? u.kinds : []).map(String);
  if (!order.length || order.length > uploads.MAX_FILES || new Set(order).size !== order.length) return null;
  if (order.some((n) => !Number.isInteger(n) || n < 0 || n >= uploads.MAX_FILES)) return null;
  if (kinds.length !== order.length || kinds.some((k) => !PHOTO_KINDS.includes(k))) return null;
  return { id: String(u.id), order, kinds };
}

/** The pictures of an upload for its preview, from memory. Never throws. */
async function uploadPreviews(upload, telegram) {
  const out = [];
  for (const n of upload.order) {
    try {
      const f = await uploads.file(upload.id, n, { telegram });
      if (f) out.push({ messageId: n + 1, data: f.data });
    } catch {
      // A picture that cannot be read is said in the notice.
    }
  }
  return out;
}

/** Thumbnails for the owner's preview: passed to the bot, never stored. */
function cleanPreviews(list) {
  const out = [];
  for (const p of Array.isArray(list) ? list.slice(0, 10) : []) {
    const id = Number(p?.messageId);
    const data = typeof p?.jpeg === 'string' && p.jpeg.length <= 140000 && /^[A-Za-z0-9+/=]+$/.test(p.jpeg) ? p.jpeg : null;
    if (Number.isInteger(id) && id > 0 && data) out.push({ messageId: id, data: Buffer.from(data, 'base64') });
  }
  return out;
}

function cleanDraft(draft, settings = null) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return null;
  const out = {};
  if (draft.hiring !== undefined) {
    const hiring = cleanHiring(draft.hiring, settings);
    if (!hiring) throw new WorkerEventError('hiring');
    out.hiring = hiring;
    out.command = text(draft.command, 500) || '';
    return out;
  }
  if (Array.isArray(draft.messages)) out.messages = draft.messages.slice(0, 5).map((m) => text(m, 500));
  if (MESSAGE_ID.test(String(draft.message_id ?? ''))) out.message_id = Number(draft.message_id);
  if (/^[1-9]\d{0,18}$/.test(String(draft.author_id ?? ''))) out.author_id = String(draft.author_id);
  if (Array.isArray(draft.held_by)) out.held_by = draft.held_by.slice(0, 10).map((h) => text(h, 120));
  // Stage 4: how sure the model said it was (0-100); in mode 'auto' it decides whether to ask.
  if (Number.isInteger(draft.confidence) && draft.confidence >= 0 && draft.confidence <= 100) out.confidence = draft.confidence;
  const actions = cleanActions(draft.actions, settings);
  if (actions.length) out.actions = actions;
  // Migration 0122: the cascade's tiers, and Haiku's recorded-only trial.
  const tiers = Array.isArray(draft.tiers) ? draft.tiers.slice(0, 3).map(cleanTier).filter(Boolean) : [];
  if (tiers.length) out.tiers = tiers;
  const trial = cleanTier(draft.trial);
  if (trial) out.trial = trial;
  // 8 December 2026 (repeats.js): who and which post a scan pick is about, so one driver gets one opening.
  const driver = text(draft.driver, 90);
  if (driver) out.driver = driver;
  const key = driverKey(driver);
  if (key) out.driver_key = key;
  if (POST_KEY.test(String(draft.post_key || ''))) out.post_key = String(draft.post_key);
  if (draft.always_tell === true) out.always_tell = true;
  // Migration 0127: the reply's type (the certainty it needs, lib/recruiterAssistant/trust.js), and a
  // relay of Safety's decision (safety_relay.py). `auto_min` is never taken from the worker: the hub sets it.
  if (trust.REPLY_TYPES.includes(draft.reply_type)) out.reply_type = draft.reply_type;
  if (RELAYS.includes(draft.relay)) out.relay = draft.relay;
  // A relay answers the recruiter's message that offered the driver, so it is clear which driver.
  if (out.relay && MESSAGE_ID.test(String(draft.reply_to ?? ''))) out.reply_to = Number(draft.reply_to);
  // A message the app sent, to edit or delete on the owner's ✅: its ids and what it says now.
  const sentIds = Array.isArray(draft.sent_ids) ? draft.sent_ids.slice(0, 10).map(String).filter((i) => MESSAGE_ID.test(i)) : [];
  if (sentIds.length) out.sent_ids = sentIds.map(Number);
  if (Array.isArray(draft.old)) out.old = draft.old.slice(0, 10).map((t) => text(t, 500) || '');
  // The owner's own command that wrote this draft (9 December 2026: "ask the rest" to a recruiter).
  const command = text(draft.command, 500);
  if (command) out.command = command;
  return Object.keys(out).length ? out : null;
}

/** @returns {object} the event ready for the store; throws WorkerEventError. */
function validate(body, mode, settings = null) {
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
    draft: cleanDraft(b.draft, settings),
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
 * An edit or a delete (11 December 2026) is the owner's command, about messages the app itself sent
 * in this chat: its own records say so (`sent_message_ids`), never the worker's word. Throws.
 */
async function checkFix(event) {
  const d = event.draft || {};
  const ids = d.sent_ids || [];
  const ok = event.source === 'command' && event.chatId && ids.length
    && (event.action === 'delete_sent' || (ids.length === 1 && (d.messages || []).length === 1 && d.messages[0]));
  if (!ok) throw new WorkerEventError('fix');
  if (!await ownerActsStore.allSentByApp(event.chatId, ids)) throw new WorkerEventError('fix: not sent by the app');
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
 * The thumbnails of a HIRING post, in the owner's private chat, before its
 * preview. They pass through memory only. Never throws.
 * @returns {Promise<boolean>} whether they were shown
 */
async function showPictures(telegram, ownerTelegramId, previews) {
  if (!telegram || !ownerTelegramId || !previews.length) return false;
  try {
    if (previews.length === 1) {
      await telegram.sendPhoto(ownerTelegramId, { source: previews[0].data }, { caption: `#${previews[0].messageId}` });
    } else {
      await telegram.sendMediaGroup(ownerTelegramId, previews.map((p) => ({
        type: 'photo', media: { source: p.data }, caption: `#${p.messageId}`,
      })));
    }
    return true;
  } catch (err) {
    console.warn(`[RA] could not show the pictures (${err?.response?.error_code || err?.code || 'error'})`);
    return false;
  }
}

/**
 * Record one reported decision and tell the owner when it is worth telling.
 * @returns {Promise<{inserted: boolean, notified: boolean}>}
 */
async function recordWorkerEvent(body, { telegram } = {}) {
  const settings = await settingsStore.getSettings();
  const event = await foldRepeatOpener(validate(body, settings.mode, settings), settings.timezone);
  if (FIXES.includes(event.action)) await checkFix(event);
  // A simple reply goes by itself at a lower certainty than the owner's setting (migration 0127).
  const lower = event.draft ? trust.autoMinFor(event, settings.autoMinConfidence, await trustStore.streaks().catch(() => ({}))) : null;
  if (lower) event.draft.auto_min = lower;
  const { inserted, event: stored } = await eventsStore.recordEvent(event);
  if (!inserted) return { inserted: false, notified: false };
  // One live draft per conversation: a newer decision about the chat retires the older drafts still waiting.
  if (['chat', 'catch_up'].includes(stored.source) && stored.chatId && !stored.draft?.message_id && !stored.draft?.hiring) {
    await supersede(stored.chatId, { newerThanId: stored.id }, { telegram });
  }
  const plan = sendPlan(stored, settings.autoMinConfidence);
  let message = noticeFor(stored, { notifyDrafts: settings.notifyDrafts, autoMinConfidence: settings.autoMinConfidence });
  // A "Needs you" about a chat the owner was told about minutes ago is recorded, not told again.
  if (message && await isRepeatQuestion(stored)) return { inserted: true, notified: false, repeat: true };
  // Migration 0123: the pictures of a HIRING post first, then the notice with its buttons.
  if (message && stored.draft?.hiring) {
    const upload = stored.draft.hiring.upload;
    if (upload) uploads.settle(upload.id);
    const pictures = upload ? await uploadPreviews(upload, telegram) : cleanPreviews(body?.previews);
    const shown = await showPictures(telegram, settings.ownerTelegramId, pictures);
    if (!shown) message += '\n\n(The pictures could not be shown here: check the message numbers in the chat.)';
  }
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
  const noticeId = Number.isInteger(sent.message_id) ? sent.message_id : null;
  await eventsStore.markOwnerNotified(stored.id, noticeId && settings.ownerTelegramId, noticeId).catch(() => {});
  if (asking && noticeId) {
    await approvalsStore.markAwaiting(stored.id, settings.ownerTelegramId, sent.message_id);
  }
  return { inserted: true, notified: true };
}

module.exports = { WorkerEventError, validate, recordWorkerEvent, tellOwner };
