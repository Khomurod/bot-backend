'use strict';

/**
 * Recruiter Assistant, stage 3 ("Ask me first"): the owner's ✅ / ✖ on a
 * draft, the worker's claim of approved drafts, and what it reports back.
 * docs/architecture/recruiter-assistant.md → Stage 3.
 *
 * - Only the saved owner, in the private chat, on the very message the draft
 *   was shown in, can approve it (ownerControl.isOwner + the stored message id).
 * - Every move is a conditional UPDATE (database/recruiterAssistant/approvals.js):
 *   a double press or a retried request changes nothing twice, and a draft is
 *   claimed by the worker once.
 * - The owner's notice is rebuilt from the stored decision and told what
 *   happened; its buttons go with the first press.
 * - Never throws to a caller that cannot handle it: the bot handler and the
 *   internal routes catch, and the Telegram edits here are best-effort.
 */

const settingsStore = require('../../database/recruiterAssistant/settings');
const approvalsStore = require('../../database/recruiterAssistant/approvals');
const { noticeFor, withStatus } = require('../../lib/recruiterAssistant/messages');
const { isOwner } = require('./ownerControl');
const learning = require('./learning');
const openedChats = require('../../database/recruiterAssistant/openedChats');
const { remindWaiting } = require('./waiting');
const trustStore = require('../../database/recruiterAssistant/trust');
const uploads = require('./uploads');

const CALLBACK_PATTERN = /^rasd:(\d{1,18}):([yn])$/;
const MAX_CLAIM = 3;
const OUTCOMES = ['sent', 'failed', 'stale'];

/** Take the buttons off a notice and say what happened. Never throws. */
async function tellOutcome(telegram, event) {
  if (!telegram || !event?.ownerChatId || !event?.ownerMessageId) return;
  const settings = await settingsStore.getSettings().catch(() => ({}));
  const notice = noticeFor(event, { autoMinConfidence: settings.autoMinConfidence });
  const text = withStatus(notice || 'Recruiter Assistant', event.status, event.sendError, event.action);
  try {
    await telegram.editMessageText(event.ownerChatId, event.ownerMessageId, undefined, text);
  } catch (err) {
    const code = err?.response?.error_code || err?.code || 'error';
    console.warn(`[RA] could not update the owner's notice (${code})`);
  }
}

/**
 * A press on ✅ / ✖. @returns {{text: string, status?: string, alert?: boolean}}
 * `status` is set when the notice should show a new state.
 */
async function press({ data, telegramUserId, chatType, messageId }) {
  const m = CALLBACK_PATTERN.exec(String(data || ''));
  if (!m) return { text: '' };
  const settings = await settingsStore.getSettings({ fresh: true });
  if (!isOwner(settings, telegramUserId, chatType)) return { text: '' };
  const [, id, choice] = m;
  const event = await approvalsStore.getEvent(id);
  if (!event || String(event.ownerMessageId) !== String(messageId)) return { text: '' };
  const moved = await approvalsStore.decide(id, choice === 'y', settings.approvalMinutes);
  if (!moved) {
    return { text: `Already answered (${event.status}).`, status: event.status };
  }
  // Photos the owner gave it (uploads.js) are kept only until the post is done with.
  if (moved.status !== 'approved') uploads.dropFor(moved);
  if (moved.status === 'expired') return { text: 'Too late: nothing was sent.', status: 'expired', alert: true };
  await countTrust(moved);
  if (moved.status === 'approved') return { text: 'Approved: it will be sent in a few seconds.', status: 'approved' };
  return { text: 'Skipped: nothing will be sent.', status: 'rejected' };
}

/**
 * Earned trust (migration 0127): a ✅ on a simple reply the hub marked counts
 * one more in a row for its type; a ✖ starts the type again. Never throws.
 */
async function countTrust(event) {
  const type = event?.draft?.reply_type;
  if (!type || !['chat', 'catch_up'].includes(event.source)) return;
  try {
    if (event.status === 'approved' && event.draft.auto_min) await trustStore.approved(type);
    else if (event.status === 'rejected') await trustStore.reset(type, 'skipped with ✖');
  } catch (err) {
    console.warn(`[RA] could not count the trust (${err?.code || err?.message || 'error'})`);
  }
}

/**
 * The worker asks for approved drafts. Old ones are expired first (and their
 * notices updated), abandoned claims are given back as failed, then at most
 * the hour's remaining sends are claimed.
 * @returns {Promise<object[]>} what the worker should send now
 */
async function claimForWorker({ telegram } = {}) {
  const settings = await settingsStore.getSettings();
  // Migration 0126: a reminder at 15 minutes (nothing is ever sent by itself because a draft waits).
  await remindWaiting({ telegram, settings });
  for (const event of await approvalsStore.expireOld(settings.approvalMinutes)) {
    uploads.dropFor(event);
    await tellOutcome(telegram, event);
  }
  for (const event of await approvalsStore.failAbandoned()) {
    uploads.dropFor(event);
    await tellOutcome(telegram, event);
  }
  // Pause and Off stop it at once: nothing approved is handed out (it expires).
  if (!['ask', 'auto'].includes(settings.mode) || settings.paused) return [];
  const room = settings.hourlySendCap - await approvalsStore.sentLastHour();
  const claimed = await approvalsStore.claimApproved(Math.min(MAX_CLAIM, room));
  return claimed.map((e) => ({
    id: e.id,
    source: e.source,
    action: e.action,
    chatId: e.chatId,
    messageIds: e.messageIds,
    draft: e.draft,
    decidedAt: e.decidedAt,
  }));
}

/**
 * A conversation moved on: its older drafts waiting for ✅ become stale and
 * their notices say so (database/recruiterAssistant/approvals.js →
 * supersedeInChat). Never throws.
 * @returns {Promise<number>} how many
 */
async function supersede(chatId, opts, { telegram } = {}) {
  try {
    const moved = await approvalsStore.supersedeInChat(chatId, opts);
    for (const event of moved) await tellOutcome(telegram, event);
    return moved.length;
  } catch (err) {
    console.warn(`[RA] could not retire the chat's older drafts (${err?.code || err?.message || 'error'})`);
    return 0;
  }
}

/**
 * The worker's report on one claimed draft. `sent` lists the messages it put
 * in Telegram, kept so they are never learned from as the owner's own answers.
 * @returns {Promise<boolean>} whether it moved
 */
async function reportFromWorker(id, { outcome, error, sent } = {}, { telegram } = {}) {
  if (!/^\d{1,18}$/.test(String(id)) || !OUTCOMES.includes(outcome)) {
    const err = new Error('invalid result');
    err.statusCode = 400;
    throw err;
  }
  // Before the move, so a report that is retried still records them.
  await learning.recordSent(String(id), sent);
  const moved = await approvalsStore.finishSend(String(id), outcome, error);
  // Migration 0124: a chat it opened (an opening message to a post's author) is read from now on.
  if (moved?.status === 'sent' && moved.draft?.message_id && /^[1-9]\d{0,18}$/.test(String(moved.draft.author_id || ''))) {
    await openedChats.noteOpened(moved.draft.author_id, Number(moved.id)).catch((err) => {
      console.warn(`[RA] could not keep the opened chat (${err?.code || err?.message || 'error'})`);
    });
  }
  if (moved) {
    uploads.dropFor(moved);
    await tellOutcome(telegram, moved);
  }
  return Boolean(moved);
}

module.exports = {
  CALLBACK_PATTERN, press, claimForWorker, reportFromWorker, tellOutcome, supersede, countTrust,
};
