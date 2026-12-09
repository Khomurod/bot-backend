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
// A draft that has waited longer than this when the reminders start (after a deploy) is not reminded:
// 9 December 2026, the first deploy reminded every old draft at once, each saying "15 min".
const REMIND_WITHIN_MINUTES = 60;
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

function waitedMinutes(event, now = new Date()) {
  const created = new Date(event?.createdAt || now).getTime();
  return Math.max(0, Math.round((now.getTime() - created) / 60000));
}

/** The reminder, sent as a reply to the draft's notice; it says how long the draft has really waited. */
function reminderText(event, { mode, approvalMinutes } = {}, now = new Date()) {
  const head = `⏰ Still waiting for your ✅ (${waitedMinutes(event, now)} min).`;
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
  REMIND_AFTER_MINUTES, REMIND_WITHIN_MINUTES, STALL_AFTER_MINUTES, STALL_TEXT, stalls, stallMinutes, waitedMinutes,
  reminderText, stalledLine,
};
