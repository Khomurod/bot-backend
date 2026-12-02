'use strict';

/**
 * The leads bot in a recruiter's PRIVATE chat: copies of the group's messages,
 * and finding what a private reply answers.
 *
 * OWNER, 2 December 2026: the group keeps EVERYTHING exactly as before. A
 * recruiter whose Telegram is linked (Settings → Recruiters & Numbers) ALSO
 * gets, privately, every message about a conversation on THEIR number:
 *
 *   - a new lead texted from their number: the lead card and the auto-SMS
 *     notice;
 *   - a candidate's text to their number (photos too: it is a copy);
 *   - Wenze's after-hours answer from their number;
 *   - an answer someone typed in the group.
 *
 * WHOSE NUMBER decides it, the mirror row's `recruiter_id`, and nothing else.
 * A lead that fell back to the shared company number is on no recruiter's
 * number and stays in the group only.
 *
 * Every copy is a LINK to the group message's mirror row
 * (`recruiter_dm_messages`), never a second mirror row, so the conversation's
 * record (and what the after-hours reply reads) stays one row per SMS. A reply
 * to the copy finds the row through that link and leaves from the same number.
 *
 * BEST-EFFORT, ALWAYS. Nothing here throws to its caller: the group already
 * has the message, and a person who blocked the bot, or a Telegram outage,
 * must never cost a lead, a mirror row or an SMS.
 */
const { sendTelegramHtmlChunks, safeSend } = require('../telegramHtml');
const { getLeadsTelegram } = require('../leadsTelegramClient');
const { groupReplyHtml, privateReplyHtml } = require('../../lib/recruiting/privateChatText');

function defaultDeps() {
  /* eslint-disable global-require */
  return {
    db: require('../../database/db'),
    rc: require('../../database/ringcentral'),
    get telegram() {
      try { return getLeadsTelegram(); } catch (_) { return null; }
    },
  };
  /* eslint-enable global-require */
}

/** A private chat id is the person's own id: positive. Group ids are negative. */
function isPrivateChatId(chatId) {
  const n = Number(chatId);
  return Number.isSafeInteger(n) && n > 0;
}

/** The recruiter, when they are active and have a linked Telegram; otherwise null. */
async function linkedRecruiter(recruiterId, deps) {
  const id = Number(recruiterId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const recruiter = await deps.rc.getRecruiterById(id);
  if (!recruiter || recruiter.active === false || !isPrivateChatId(recruiter.telegram_user_id)) return null;
  return recruiter;
}

/**
 * Send one thing to a recruiter's private chat and link what arrived to a
 * mirror row. Exactly one of `copyFrom` (a group message: kept as it is, photos
 * included), `html` or `text`.
 *
 * @returns {Promise<{ok: boolean, reason?: string, messageIds?: number[]}>}
 */
async function sendToRecruiter({
  recruiterId, mirrorId = null, copyFrom = null, html = null, text = null, telegram: given = null,
}, deps = defaultDeps()) {
  try {
    const recruiter = await linkedRecruiter(recruiterId, deps);
    if (!recruiter) return { ok: false, reason: 'not_linked' };
    // The caller's client when it has one (the same bot that posted in the group).
    const telegram = given || deps.telegram;
    if (!telegram) return { ok: false, reason: 'no_bot' };

    const chatId = String(recruiter.telegram_user_id);
    const ids = [];
    if (copyFrom) {
      const copied = await safeSend(
        () => telegram.copyMessage(chatId, copyFrom.chatId, copyFrom.messageId),
        { maxAttempts: 2 },
      );
      if (copied?.message_id) ids.push(copied.message_id);
    } else if (html) {
      const sent = await sendTelegramHtmlChunks(telegram, chatId, html);
      sent.forEach((m) => { if (m?.message_id) ids.push(m.message_id); });
    } else if (text) {
      const sent = await safeSend(() => telegram.sendMessage(chatId, text), { maxAttempts: 2 });
      if (sent?.message_id) ids.push(sent.message_id);
    }

    if (mirrorId) {
      for (const messageId of ids) {
        await deps.db.linkRecruiterDmMessage({
          telegramChatId: chatId, telegramMessageId: messageId, mirrorId, recruiterId: recruiter.id,
        });
      }
    }
    return { ok: ids.length > 0, messageIds: ids };
  } catch (err) {
    // The recruiter's id only: never the number, the candidate or the text.
    console.warn(`[LeadsBotDM] Could not write to recruiter ${recruiterId} privately: ${err.message}`);
    return { ok: false, reason: 'send_failed' };
  }
}

/**
 * A new lead texted from a recruiter's own number: the lead card, then a copy
 * of the group's auto-SMS notice. Both answer to the notice's mirror row, so a
 * reply to either texts the candidate.
 */
async function sendLeadToRecruiter({
  recruiterId, leadText, notice, telegram = null,
}, deps = defaultDeps()) {
  if (!recruiterId || !notice?.ok || !notice.mirrorId) return { ok: false, reason: 'nothing_to_send' };
  const card = await sendToRecruiter({
    recruiterId, mirrorId: notice.mirrorId, text: leadText, telegram,
  }, deps);
  if (card.reason === 'not_linked') return card;
  return sendToRecruiter({
    recruiterId,
    mirrorId: notice.mirrorId,
    copyFrom: { chatId: notice.telegramChatId, messageId: notice.telegramMessageId },
    telegram,
  }, deps);
}

/** Someone answered in the group: show it in the conversation owner's private chat. */
async function sendGroupReplyToRecruiter({
  mirror, text, fromName = null, fromNumber = null, telegram = null,
}, deps = defaultDeps()) {
  return sendToRecruiter({
    recruiterId: mirror?.recruiter_id,
    mirrorId: mirror?.id,
    html: groupReplyHtml({ fromName, phone: mirror?.driver_phone, fromNumber, text }),
    telegram,
  }, deps);
}

/**
 * The mirror row a PRIVATE reply answers, and whose chat it is.
 *
 * Returns null for a group chat (the caller's own lookup covers those). In a
 * private chat it answers only while the chat is STILL linked, to the same
 * recruiter the copy was sent to: an unlinked person keeps the old messages on
 * their phone, and must not be able to text from a recruiter's number with
 * them. Throws a 403 with words for the person when that is the case.
 */
async function findPrivateReply(telegramChatId, replyToMessageId, deps = defaultDeps()) {
  if (!isPrivateChatId(telegramChatId)) return null;
  const chatId = Number(telegramChatId);
  const recruiter = await deps.db.getRecruiterByTelegramUserId(chatId);
  if (!recruiter || recruiter.active === false) {
    const err = new Error('This chat is not linked to a recruiter. Press /start to see how to get linked.');
    err.statusCode = 403;
    throw err;
  }
  const mirror = await deps.db.getMirrorByDmMessage(chatId, replyToMessageId);
  if (!mirror) return { recruiter, mirror: null };
  if (String(mirror.dm_recruiter_id) !== String(recruiter.id)) {
    const err = new Error('That message belongs to another recruiter\'s number.');
    err.statusCode = 403;
    throw err;
  }
  return { recruiter, mirror };
}

/**
 * Show a private answer in the group, as a reply to the conversation's group
 * message. Returns the group message id, or null when it could not be posted
 * (the SMS has gone either way).
 */
async function postPrivateReplyToGroup(telegram, {
  mirror, recruiter, text, fromNumber = null,
}) {
  if (!telegram) return null;
  const html = privateReplyHtml({
    recruiterName: recruiter?.name, phone: mirror.driver_phone, fromNumber, text,
  });
  const replyTo = Number(mirror.telegram_message_id);
  const extra = replyTo > 0 ? { reply_to_message_id: replyTo, allow_sending_without_reply: true } : {};
  try {
    const sent = await sendTelegramHtmlChunks(telegram, mirror.telegram_chat_id, html, extra);
    return sent?.[0]?.message_id ?? null;
  } catch (err) {
    console.warn(`[LeadsBotDM] Could not show recruiter ${recruiter?.id}'s private answer in the group: ${err.message}`);
    return null;
  }
}

module.exports = {
  defaultDeps,
  isPrivateChatId,
  linkedRecruiter,
  sendToRecruiter,
  sendLeadToRecruiter,
  sendGroupReplyToRecruiter,
  findPrivateReply,
  postPrivateReplyToGroup,
};
