'use strict';

/**
 * Recruiter Assistant: a second opening for the same driver, and a second
 * "Needs you" about the same chat, are recorded and go no further
 * (lib/recruiterAssistant/repeats.js says why and for how long).
 * docs/architecture/recruiter-assistant.md → Repeats.
 */

const eventsStore = require('../../database/recruiterAssistant/events');
const {
  OPENER_REPEAT_HOURS, QUESTION_REPEAT_MINUTES, AUTHOR_MEMORY_DAYS, OPENERS_PER_DAY, dayFullReason, isOpener, isFoldableQuestion, authorVerdict,
  heldWords, repeatReason,
} = require('../../lib/recruiterAssistant/repeats');

/**
 * A validated event about to be recorded: an opening for a post or a driver
 * already offered within the day, or for a driver by name already offered to
 * the same author within the week, becomes a silent record (nothing is sent
 * and the owner is not told), naming the first one. An opening for an author
 * written to within the week that cannot be told apart by name is held for
 * the owner's ✅. Once the day's openings are used up (OPENERS_PER_DAY, in the
 * owner's time zone), every further one is a silent record too. Otherwise unchanged.
 * @returns {Promise<object>} the event to record
 */
async function foldRepeatOpener(event, timezone) {
  if (!isOpener(event)) return event;
  const d = event.draft;
  const first = await eventsStore.findRecentOpener({
    authorId: d.author_id || null, postKey: d.post_key || null, driverKey: d.driver_key || null, hours: OPENER_REPEAT_HOURS,
  });
  if (first) return folded(event, first);
  if (await eventsStore.openersToday(timezone) >= OPENERS_PER_DAY) {
    return { ...event, action: 'silent', reason: dayFullReason(event.reason).slice(0, 1000) };
  }
  // The same author within the week: the same driver by name is folded; one that cannot be told apart waits for ✅.
  const found = authorVerdict(d.driver_key || null, await eventsStore.recentOpenersTo(d.author_id, AUTHOR_MEMORY_DAYS));
  if (!found) return event;
  if (found.verdict === 'fold') return folded(event, found.first);
  if (event.action !== 'reply') return event;
  return { ...event, draft: { ...d, held_by: [...(d.held_by || []), heldWords(found.first)].slice(0, 10) } };
}

function folded(event, first) {
  return {
    ...event,
    action: 'silent',
    draft: { ...event.draft, repeat_of: first.id },
    reason: repeatReason(first, event.reason).slice(0, 1000),
  };
}

/** Whether a recorded "Needs you" repeats one the owner was told about the same chat moments ago. */
async function isRepeatQuestion(stored) {
  if (!isFoldableQuestion(stored)) return false;
  return eventsStore.askedRecently(stored.chatId, stored.id, QUESTION_REPEAT_MINUTES);
}

module.exports = { foldRepeatOpener, isRepeatQuestion };
