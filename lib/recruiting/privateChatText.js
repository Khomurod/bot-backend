'use strict';

/**
 * What the leads bot says in a recruiter's PRIVATE chat, and the two notes
 * that keep the group and the private chat telling the same story. Pure.
 *
 * Since 2 December 2026 (owner) a recruiter whose Telegram is linked gets the
 * leads and texts on their own number privately as well as in the group, and
 * can answer there. Whatever is answered in one place is shown in the other,
 * so nobody answers a candidate a second time because they only looked in one.
 */
const { escapeHtml } = require('../notifications/compose');

const HOW_TO_REPLY = 'To answer a candidate by SMS, reply to their message here.';

function displayName({ firstName = null, lastName = null } = {}) {
  return [firstName, lastName].map((part) => String(part || '').trim()).filter(Boolean).join(' ');
}

/** The answer to /start: linked (and to whom), or how to get linked. Plain text. */
function startReply({ telegramUserId, firstName = null, recruiter = null }) {
  if (recruiter) return linkedNotice(recruiter);
  const hi = String(firstName || '').trim();
  return `👋 Hi${hi ? ` ${hi}` : ''}! To get your leads and texts here, ask an administrator `
    + 'to link you in Wenze: Settings → Recruiters & Numbers → your card → Telegram.\n'
    + `Your Telegram ID: ${telegramUserId}`;
}

/** Sent when an administrator links the account, and to a linked person's /start. Plain text. */
function linkedNotice(recruiter) {
  const number = String(recruiter?.phone_number || '').trim();
  return `✅ You are linked to ${recruiter?.name || 'a recruiter'}${number ? ` (${number})` : ''}.\n`
    + 'New leads and texts to this number will come here too. They still go to the group as well.\n'
    + HOW_TO_REPLY;
}

function smsLine(phone, fromNumber) {
  const from = String(fromNumber || '').trim();
  return `SMS to ${escapeHtml(phone)}${from ? ` from ${escapeHtml(from)}` : ''}`;
}

/** In the GROUP: what a recruiter answered from their private chat. HTML. */
function privateReplyHtml({ recruiterName, phone, fromNumber, text }) {
  const who = String(recruiterName || '').trim() || 'A recruiter';
  return `💬 <b>${escapeHtml(who)}</b> answered privately, ${smsLine(phone, fromNumber)}:\n`
    + `<pre>${escapeHtml(text)}</pre>`;
}

/** In the PRIVATE chat: what someone answered in the group. HTML. */
function groupReplyHtml({ fromName, phone, fromNumber, text }) {
  const who = String(fromName || '').trim();
  return `💬 ${who ? `<b>${escapeHtml(who)}</b> answered` : 'Answered'} in the group, ${smsLine(phone, fromNumber)}:\n`
    + `<pre>${escapeHtml(text)}</pre>`;
}

module.exports = {
  HOW_TO_REPLY,
  displayName,
  startReply,
  linkedNotice,
  privateReplyHtml,
  groupReplyHtml,
};
