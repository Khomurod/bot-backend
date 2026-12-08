'use strict';

/**
 * Recruiter Assistant: the same thing twice. Pure.
 * docs/architecture/recruiter-assistant.md → Repeats.
 *
 * 8 December 2026: one driver posted in two groups got two openings (same
 * author, same text), and one chat brought the owner eight "Needs you" notices
 * in seven minutes. A second opening for the same post or the same driver
 * within a day is recorded and nothing more; a second "Needs you" about the
 * same chat within 15 minutes is recorded and not told.
 */

const OPENER_REPEAT_HOURS = 24;
const QUESTION_REPEAT_MINUTES = 15;
const POST_KEY = /^[0-9a-f]{16}$/;

/**
 * A driver's name made comparable: letters only, accents dropped, words of two
 * letters or more, in any order ("DOE SAM" = "Sam Doe"). A single
 * word is not a name to match on: null.
 */
function driverKey(name) {
  const words = String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 2);
  const unique = [...new Set(words)].sort();
  return unique.length >= 2 ? unique.join(' ').slice(0, 90) : null;
}

/** Whether a reported decision is an opening to a post's author (a scan pick). */
function isOpener(event) {
  return ['scan', 'catch_up'].includes(event?.source)
    && ['reply', 'ask_owner'].includes(event?.action)
    && Boolean(event?.draft?.message_id);
}

/** Whether a recorded decision is a plain "Needs you" about a conversation that may be folded. */
function isFoldableQuestion(event) {
  return event?.action === 'ask_owner'
    && Boolean(event.chatId)
    && !event.draft?.message_id
    && !event.draft?.always_tell
    && !(Array.isArray(event.draft?.actions) && event.draft.actions.length);
}

function repeatReason(first, reason) {
  const where = first.chatTitle ? ` in ${first.chatTitle}` : '';
  const post = first.messageId ? `post #${first.messageId}` : 'an earlier post';
  return `Already offered: the same driver as ${post}${where}, so no second opening. ${reason || ''}`.trim();
}

module.exports = {
  OPENER_REPEAT_HOURS, QUESTION_REPEAT_MINUTES, POST_KEY, driverKey, isOpener, isFoldableQuestion, repeatReason,
};
