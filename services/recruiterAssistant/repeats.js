'use strict';

/**
 * Recruiter Assistant: a second opening for the same driver, and a second
 * "Needs you" about the same chat, are recorded and go no further
 * (lib/recruiterAssistant/repeats.js says why and for how long).
 * docs/architecture/recruiter-assistant.md → Repeats.
 */

const eventsStore = require('../../database/recruiterAssistant/events');
const {
  OPENER_REPEAT_HOURS, QUESTION_REPEAT_MINUTES, isOpener, isFoldableQuestion, repeatReason,
} = require('../../lib/recruiterAssistant/repeats');

/**
 * A validated event about to be recorded: an opening for a post or a driver
 * already offered within the day becomes a silent record (nothing is sent and
 * the owner is not told), naming the first one. Otherwise unchanged.
 * @returns {Promise<object>} the event to record
 */
async function foldRepeatOpener(event) {
  if (!isOpener(event)) return event;
  const d = event.draft;
  const first = await eventsStore.findRecentOpener({
    authorId: d.author_id || null, postKey: d.post_key || null, driverKey: d.driver_key || null, hours: OPENER_REPEAT_HOURS,
  });
  if (!first) return event;
  return {
    ...event,
    action: 'silent',
    draft: { ...d, repeat_of: first.id },
    reason: repeatReason(first, event.reason).slice(0, 1000),
  };
}

/** Whether a recorded "Needs you" repeats one the owner was told about the same chat moments ago. */
async function isRepeatQuestion(stored) {
  if (!isFoldableQuestion(stored)) return false;
  return eventsStore.askedRecently(stored.chatId, stored.id, QUESTION_REPEAT_MINUTES);
}

module.exports = { foldRepeatOpener, isRepeatQuestion };
