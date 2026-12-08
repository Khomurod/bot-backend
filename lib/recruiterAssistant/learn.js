'use strict';

/**
 * Recruiter Assistant: the owner's teaching words, read without a model. Pure.
 * docs/architecture/recruiter-assistant.md → Learning.
 *
 * - "/learn <text>" or "<text> /learn": a lesson, kept in the owner's own words
 *   (never rewritten) and read by the model with every decision from then on.
 * - "/learn" alone: the list of lessons, with how to remove one.
 * - "/forget 12": lesson 12 is no longer used.
 * Anything else is not a teaching message, and goes to the assistant as words.
 */

const START = /^\/learn(?:@[a-z0-9_]+)?(?=\s|$)/i;
const END = /(?:^|\s)\/learn(?:@[a-z0-9_]+)?\s*$/i;
const FORGET = /^\/forget(?:@[a-z0-9_]+)?(?:\s+#?(\d{1,18}))?\s*$/i;
const MAX_LESSON = 2000;
const MAX_CONTEXT = 1500;

/**
 * @returns {null | {kind: 'learn', lesson: string} | {kind: 'list'} | {kind: 'forget', id: string|null}}
 */
function parseTeaching(text) {
  const clean = String(text || '').trim();
  if (!clean) return null;
  const forget = FORGET.exec(clean);
  if (forget) return { kind: 'forget', id: forget[1] || null };
  let lesson = null;
  if (START.test(clean)) lesson = clean.replace(START, '');
  else if (END.test(clean)) lesson = clean.replace(END, '');
  if (lesson === null) return null;
  lesson = lesson.trim();
  if (!lesson) return { kind: 'list' };
  return { kind: 'learn', lesson: lesson.slice(0, MAX_LESSON) };
}

function day(value) {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
}

/** The lessons as the owner sees them (bot and page chat). */
function lessonsList(lessons) {
  if (!lessons.length) {
    return 'No lessons yet. To teach me, write /learn and what to do or not to do, at the start or the end of '
      + 'your message. You can send it as a reply to one of my drafts, so I know which one you mean.';
  }
  const lines = lessons.map((l) => `#${l.id} (${day(l.createdAt)}): ${l.text.length > 300 ? `${l.text.slice(0, 300)}…` : l.text}`);
  return `What you taught me (${lessons.length}):\n\n${lines.join('\n')}\n\nTo remove one: /forget and its number, for example /forget ${lessons[0].id}`;
}

function learnedText(lesson) {
  return `Learned (#${lesson.id}). I follow it from the next message on. To undo it: /forget ${lesson.id}`;
}

/**
 * The lessons for the model, oldest first: a newer lesson is read after an
 * older one and wins where they disagree. The draft a lesson was about is
 * quoted, marked as what the owner was looking at.
 */
function lessonsPromptText(lessons) {
  if (!lessons || !lessons.length) return '';
  const items = lessons.map((l) => {
    const about = l.context ? `\n  (The owner taught this about the following draft of yours: """${String(l.context).slice(0, MAX_CONTEXT)}""")` : '';
    return `- #${l.id} (${day(l.createdAt)}): ${l.text}${about}`;
  });
  return 'THE OWNER\'S LESSONS. The owner taught you these with /learn, often after a mistake. Follow every one; '
    + 'where a lesson disagrees with the rules above or with an older lesson, the newer lesson wins.\n'
    + items.join('\n');
}

module.exports = { parseTeaching, lessonsList, learnedText, lessonsPromptText, MAX_CONTEXT };
