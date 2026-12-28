'use strict';

/**
 * Recruiter Assistant: drafts waiting for the owner's ✅, and "Needs you"
 * notices nobody answered, are reminded once (lib/recruiterAssistant/waiting.js
 * says when and why). Nothing is sent by itself because a draft waits. Never
 * throws to its caller.
 */

const approvalsStore = require('../../database/recruiterAssistant/approvals');
const {
  REMIND_AFTER_MINUTES, REMIND_WITHIN_MINUTES, reminderText, questionReminderText,
} = require('../../lib/recruiterAssistant/waiting');

async function remind(telegram, event, words) {
  if (!telegram || !event.ownerChatId || !event.ownerMessageId) return;
  try {
    await telegram.sendMessage(event.ownerChatId, words, {
      reply_parameters: { message_id: event.ownerMessageId, allow_sending_without_reply: true },
    });
  } catch (err) {
    console.warn(`[RA] could not remind the owner (${err?.response?.error_code || err?.code || 'error'})`);
  }
}

/** Remind, once, each draft and each "Needs you" that has waited 15 minutes (not one over an hour old). */
async function remindWaiting({ telegram, settings }) {
  try {
    for (const event of await approvalsStore.dueForReminder(REMIND_AFTER_MINUTES, REMIND_WITHIN_MINUTES)) {
      await remind(telegram, event, reminderText(event, settings));
    }
    for (const event of await approvalsStore.questionsDue(REMIND_AFTER_MINUTES, REMIND_WITHIN_MINUTES)) {
      await remind(telegram, event, questionReminderText(event));
    }
  } catch (err) {
    console.warn(`[RA] reminders skipped this time (${err?.code || err?.message || 'error'})`);
  }
}

module.exports = { remindWaiting };
