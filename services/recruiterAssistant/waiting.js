'use strict';

/**
 * Recruiter Assistant: drafts waiting for the owner's ✅ — reminded once, and a
 * reply in a conversation replaced by a holding "checking" in mode Auto
 * (lib/recruiterAssistant/waiting.js says when and why).
 *
 * The holding reply is a new decision, made once (its event key names the
 * draft) and approved like any sure decision in Auto: the worker sends it only
 * if the recruiter's message is still the newest one in the chat, within the
 * owner's hourly cap. Never throws to its caller.
 */

const approvalsStore = require('../../database/recruiterAssistant/approvals');
const eventsStore = require('../../database/recruiterAssistant/events');
const { noticeFor, withStatus } = require('../../lib/recruiterAssistant/messages');
const {
  REMIND_AFTER_MINUTES, REMIND_WITHIN_MINUTES, STALL_TEXT, reminderText, stallMinutes, stalledLine,
} = require('../../lib/recruiterAssistant/waiting');

async function remind(telegram, event, settings) {
  if (!telegram || !event.ownerChatId || !event.ownerMessageId) return;
  try {
    await telegram.sendMessage(event.ownerChatId, reminderText(event, settings), {
      reply_parameters: { message_id: event.ownerMessageId, allow_sending_without_reply: true },
    });
  } catch (err) {
    console.warn(`[RA] could not remind the owner (${err?.response?.error_code || err?.code || 'error'})`);
  }
}

async function stall(telegram, event, settings, minutes) {
  const { event: holding } = await eventsStore.recordEvent({
    eventKey: `stall:${event.id}`,
    mode: settings.mode,
    source: 'system',
    chatId: event.chatId,
    chatTitle: event.chatTitle,
    messageIds: event.messageIds,
    outcome: 'decided',
    action: 'reply',
    draft: { messages: [STALL_TEXT], stall_of: String(event.id) },
    reason: `No answer from the owner in ${minutes} min to draft #${event.id}: a holding reply, no commitments.`,
  });
  if (holding) await approvalsStore.approveAutomatically(holding.id, event.ownerChatId, null);
  if (!telegram || !event.ownerChatId || !event.ownerMessageId) return;
  const notice = noticeFor(event, { autoMinConfidence: settings.autoMinConfidence }) || 'Recruiter Assistant';
  try {
    await telegram.editMessageText(event.ownerChatId, event.ownerMessageId, undefined, withStatus(notice, stalledLine(minutes)));
  } catch (err) {
    console.warn(`[RA] could not update the owner's notice (${err?.response?.error_code || err?.code || 'error'})`);
  }
}

/** Remind what waits 15 minutes; in Auto, give a reply that waits 30 minutes a holding "checking". */
async function remindAndStall({ telegram, settings }) {
  try {
    for (const event of await approvalsStore.dueForReminder(REMIND_AFTER_MINUTES, REMIND_WITHIN_MINUTES)) await remind(telegram, event, settings);
    if (settings.mode !== 'auto' || settings.paused) return;
    const minutes = stallMinutes(settings.approvalMinutes);
    for (const event of await approvalsStore.expireForStall(minutes)) await stall(telegram, event, settings, minutes);
  } catch (err) {
    console.warn(`[RA] reminders and holding replies skipped this time (${err?.code || err?.message || 'error'})`);
  }
}

module.exports = { remindAndStall };
