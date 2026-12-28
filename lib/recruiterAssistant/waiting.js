'use strict';

/**
 * Recruiter Assistant: a draft that waits for the owner's ✅, or a "Needs you" that waits for his answer. Pure.
 * docs/architecture/recruiter-assistant.md → Stage 3.
 *
 * The owner, 9 December 2026: drafts expired after two hours ("Too late") and
 * the recruiter got no answer. After 15 minutes the owner is reminded once.
 * Nothing is ever sent by itself because a draft waits: the holding "checking"
 * that was sent at 30 minutes went to a recruiter who had just said "yes,
 * available" (same day), where the next step was to ask for the CDL.
 */

const REMIND_AFTER_MINUTES = 15;
// A draft that has waited longer than this when the reminders start (after a deploy) is not reminded:
// 9 December 2026, the first deploy reminded every old draft at once, each saying "15 min".
const REMIND_WITHIN_MINUTES = 60;

function waitedMinutes(event, now = new Date()) {
  const created = new Date(event?.createdAt || now).getTime();
  return Math.max(0, Math.round((now.getTime() - created) / 60000));
}

/** The reminder, sent as a reply to the draft's notice; it says how long the draft has really waited. */
function reminderText(event, { approvalMinutes } = {}, now = new Date()) {
  return `⏰ Still waiting for your ✅ (${waitedMinutes(event, now)} min). It expires at ${Number(approvalMinutes) || 0} min.`;
}

/** The reminder of a "Needs you" with nothing to send (28 December 2026), as a reply to it. */
function questionReminderText(event, now = new Date()) {
  return `⏰ ${String(event?.chatTitle || 'This chat').slice(0, 120)} still has no answer (${waitedMinutes(event, now)} min). It needs you.`;
}

module.exports = { REMIND_AFTER_MINUTES, REMIND_WITHIN_MINUTES, waitedMinutes, reminderText, questionReminderText };
