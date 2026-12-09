'use strict';

/**
 * Recruiter Assistant: a draft that waits for the owner's ✅. Pure.
 * docs/architecture/recruiter-assistant.md → Stage 3.
 *
 * The owner, 9 December 2026: drafts expired after two hours ("Too late") and
 * the recruiter got no answer. After 15 minutes the owner is reminded once.
 * After 30 minutes (or the owner's approval time, if shorter), in mode Auto, a
 * reply in a conversation is replaced by a holding "checking": no commitment,
 * no number, nothing else. An opening to a post's author is never stalled.
 */

const REMIND_AFTER_MINUTES = 15;
const STALL_AFTER_MINUTES = 30;
const STALL_TEXT = 'checking';

/** Whether this waiting draft is one that becomes "checking" (mode Auto, a reply in a conversation). */
function stalls(event, mode) {
  return mode === 'auto' && event?.action === 'reply' && ['chat', 'catch_up'].includes(event?.source)
    && !event?.draft?.message_id;
}

function stallMinutes(approvalMinutes) {
  return Math.min(STALL_AFTER_MINUTES, Number(approvalMinutes) || STALL_AFTER_MINUTES);
}

/** The reminder, sent as a reply to the draft's notice. */
function reminderText(event, { mode, approvalMinutes } = {}) {
  const head = `⏰ Still waiting for your ✅ (${REMIND_AFTER_MINUTES} min).`;
  if (stalls(event, mode)) {
    return `${head} With no answer at ${stallMinutes(approvalMinutes)} min, the recruiter is told "${STALL_TEXT}" and nothing else.`;
  }
  return `${head} It expires at ${Number(approvalMinutes) || 0} min.`;
}

/** The line on the draft's notice once the holding reply is on its way. */
function stalledLine(minutes) {
  return `⌛ No answer in ${minutes} min: the recruiter is being told "${STALL_TEXT}" (nothing else). Answer them yourself.`;
}

module.exports = {
  REMIND_AFTER_MINUTES, STALL_AFTER_MINUTES, STALL_TEXT, stalls, stallMinutes, reminderText, stalledLine,
};
