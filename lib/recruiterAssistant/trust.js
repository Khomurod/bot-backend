'use strict';

/**
 * Recruiter Assistant: how sure a reply must be to go out by itself in mode
 * "auto", by its type (the owner, 11 December 2026). Pure.
 *
 * From the bot chat of 8-10 December: none of the 16 drafts at 80-84% was
 * approved by itself, yet most of them were the simplest answers ("how much
 * are you selling him for?", "got you", "checking", "the newest we have 2023
 * FRHT"). So:
 * - A SIMPLE reply in a conversation (the price question, "got you" or a
 *   greeting, "checking", the truck-year answer, a request for documents)
 *   goes by itself at SIMPLE_MIN (80%). The model names the type; the words
 *   are checked here too: short, no number other than a truck year, nothing
 *   about money, terms, a decline, Safety, HIRING or a start.
 * - Earned trust: after TRUST_AFTER drafts of one simple type approved with ✅
 *   in a row, that type goes by itself at TRUSTED_MIN (70%). A ✖ on one, or
 *   the owner answering a chat differently from its draft, starts it again.
 * - Everything else (money, terms, declines, HIRING, anything else) keeps the
 *   owner's setting, autoMinConfidence. Nothing here ever raises it, and the
 *   guards and the pre-send check still hold a draft whatever its type.
 */

const REPLY_TYPES = Object.freeze([
  'price_question', 'acknowledge', 'checking', 'truck_year', 'documents_request',
  'money', 'terms', 'decline', 'hiring', 'other',
]);
const SIMPLE_TYPES = Object.freeze(['price_question', 'acknowledge', 'checking', 'truck_year', 'documents_request']);
const TYPE_WORDS = Object.freeze({
  price_question: 'the price question',
  acknowledge: '"got you" / greeting',
  checking: '"checking"',
  truck_year: 'the truck year',
  documents_request: 'a request for documents',
});
const SIMPLE_MIN = 80;
const TRUSTED_MIN = 70;
const TRUST_AFTER = 5;
const MAX_TEXT = 200;
const NOT_SIMPLE = /[$%]|\b(?:cpm|cents?|fee|fees|pay|paid|rate|percent|gross|miles?|lease|o\/o|owner|declin\w*|sorry|safety|mvr|psp|clearinghouse|clh|hire|hired|hiring|start|orientation|drug|test|approved?|deposit|price is|we pay)\b/i;
const YEAR = /\b20[1-3]\d\b/g;

/** Whether the words are as simple as the type says: short, no number but a truck year, no money or terms. */
function simpleWords(messages, type) {
  const list = Array.isArray(messages) ? messages.map((m) => String(m || '')) : [];
  const text = list.join(' ').trim();
  if (!text || text.length > MAX_TEXT || list.length > 2) return false;
  const rest = type === 'truck_year' ? text.replace(YEAR, '') : text;
  return !/\d/.test(rest) && !NOT_SIMPLE.test(rest);
}

/**
 * The certainty this event needs to go by itself: lower than the owner's
 * setting only for a simple reply in a conversation. @returns {number|null}
 * null when the owner's setting applies.
 */
function autoMinFor(event, ownerMin, streaks = {}) {
  const draft = event?.draft;
  if (!draft || draft.hiring || draft.relay || draft.message_id || (draft.actions || []).length) return null;
  if (!['chat', 'catch_up'].includes(event.source) || event.action !== 'reply') return null;
  if (!SIMPLE_TYPES.includes(draft.reply_type) || !simpleWords(draft.messages, draft.reply_type)) return null;
  const wanted = (Number(streaks[draft.reply_type]) || 0) >= TRUST_AFTER ? TRUSTED_MIN : SIMPLE_MIN;
  const owner = Number(ownerMin) || 85;
  return wanted < owner ? wanted : null;
}

/** The one line in /recruiter about it. */
function trustLine(streaks = {}) {
  const parts = SIMPLE_TYPES.map((t) => {
    const n = Math.max(0, Number(streaks[t]) || 0);
    return n >= TRUST_AFTER ? `${TYPE_WORDS[t]} trusted (${TRUSTED_MIN}%+)` : (n ? `${TYPE_WORDS[t]} ${n}/${TRUST_AFTER}` : null);
  }).filter(Boolean);
  return `Simple replies: by itself at ${SIMPLE_MIN}%+${parts.length ? `; ${parts.join(', ')}` : ''}`;
}

module.exports = {
  REPLY_TYPES, SIMPLE_TYPES, SIMPLE_MIN, TRUSTED_MIN, TRUST_AFTER, simpleWords, autoMinFor, trustLine,
};
