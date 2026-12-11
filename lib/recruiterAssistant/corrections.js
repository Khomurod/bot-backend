'use strict';

/**
 * Recruiter Assistant: whether the owner's answer in a chat CORRECTED the
 * app's draft there (migration 0127). Pure.
 *
 * The owner typing the draft's words himself is not a correction; anything
 * that shares less than half its words with the draft is. Uzbek is written
 * with o' / o‘ / oʻ / o` alike: the marks are dropped before comparing.
 */

const MARKS = /['‘’ʻʼ`]/g;
const WORD = /[^\W_]+/gu;
const SAME = 0.5;

function words(text) {
  const found = String(text || '').toLowerCase().replace(MARKS, '').match(WORD) || [];
  return new Set(found.filter((w) => w.length >= 2));
}

/** @returns {boolean} the owner's reply says something else than the draft */
function isCorrection(draftMessages, ownerReply) {
  const a = words((draftMessages || []).join(' '));
  const b = words(ownerReply);
  if (!a.size || !b.size) return false;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared += 1;
  return shared / (a.size + b.size - shared) < SAME;
}

module.exports = { isCorrection, words };
