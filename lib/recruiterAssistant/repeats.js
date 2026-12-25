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
 *
 * The same day, a recruiter whose driver was turned down reposted him with
 * other words and no name, and was written to again. A recruiter written to in
 * the last 7 days: the same driver by name is never opened again; a post that
 * cannot be told apart by name waits for the owner's ✅ in every mode.
 *
 * Never more than 12 openings in one day (the owner's order of December 2026:
 * Telegram limits an account that sends many cold messages). The model sees one
 * group at a time and cannot count the day, so it is counted here, now that
 * known recruiters need no ✅.
 */

const OPENER_REPEAT_HOURS = 24;
const QUESTION_REPEAT_MINUTES = 15;
const AUTHOR_MEMORY_DAYS = 7;
const OPENERS_PER_DAY = 12;
const POST_KEY = /^[0-9a-f]{16}$/;

/**
 * A driver's name made comparable: letters only, accents dropped, words of two
 * letters or more, in any order ("DOE SAM" = "Sam Doe"). A single
 * word is not a name to match on: null.
 */
function driverKey(name) {
  const words = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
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

/**
 * An opening for an author written to in the last days (`earlier`, newest
 * first, from the store): 'fold' when one was about the same driver by name,
 * 'hold' when the drivers cannot be told apart by name, null when every
 * earlier one names another driver (or there is none).
 * @returns {{verdict: 'fold'|'hold', first: object}|null}
 */
function authorVerdict(key, earlier) {
  const list = Array.isArray(earlier) ? earlier : [];
  if (!list.length) return null;
  const same = key ? list.find((e) => e.driverKey === key) : null;
  if (same) return { verdict: 'fold', first: same };
  if (key && list.every((e) => e.driverKey && e.driverKey !== key)) return null;
  return { verdict: 'hold', first: list[0] };
}

function heldWords(first) {
  const day = first.createdAt ? new Date(first.createdAt).toISOString().slice(0, 16).replace('T', ' ') : 'this week';
  const post = first.messageId ? `post #${first.messageId}` : 'a post';
  return `already written to on ${day} UTC about ${post}: same driver?`.slice(0, 120);
}

function repeatReason(first, reason) {
  const where = first.chatTitle ? ` in ${first.chatTitle}` : '';
  const post = first.messageId ? `post #${first.messageId}` : 'an earlier post';
  return `Already offered: the same driver as ${post}${where}, so no second opening. ${reason || ''}`.trim();
}

function dayFullReason(reason) {
  return `Not offered: ${OPENERS_PER_DAY} openings already went out today, your limit. ${reason || ''}`.trim();
}

module.exports = {
  OPENER_REPEAT_HOURS, QUESTION_REPEAT_MINUTES, AUTHOR_MEMORY_DAYS, OPENERS_PER_DAY, dayFullReason, POST_KEY, driverKey, isOpener, isFoldableQuestion,
  authorVerdict, heldWords, repeatReason,
};
