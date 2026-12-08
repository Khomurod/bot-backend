'use strict';

/**
 * Recruiter Assistant learning: the owner's /learn lessons, and the examples of
 * the owner's own past answers the worker reads from Telegram.
 * docs/architecture/recruiter-assistant.md → Learning.
 *
 * - A lesson is the owner's own words, kept as written (no model rewrites
 *   it), from the verified owner in the bot or a super administrator on the
 *   page. It needs no ✅: writing /learn is the owner's decision. The worker
 *   reads the lessons with its settings, so a new one counts within a minute.
 * - Examples come only from the worker, checked here: a pair "recruiter wrote →
 *   owner answered" from the owner's chats, never a message the assistant sent.
 */

const learningStore = require('../../database/recruiterAssistant/learning');
const { lessonsList, learnedText, lessonsPromptText, MAX_CONTEXT } = require('../../lib/recruiterAssistant/learn');

const CHAT_ID = /^-?[1-9]\d{0,18}$/;
const MESSAGE_ID = /^[1-9]\d{0,18}$/;
const MAX_PAIRS = 200;
const MAX_TEXT = 1000;

/** Carry out a parsed /learn, /learn list or /forget. @returns {Promise<string>} the answer to the owner */
async function teach(teaching, { channel, context = null, store = learningStore } = {}) {
  if (teaching.kind === 'learn') {
    const about = context ? String(context).trim().slice(0, MAX_CONTEXT) || null : null;
    return learnedText(await store.addLesson(channel, teaching.lesson, about));
  }
  if (teaching.kind === 'forget') {
    if (!teaching.id) return `Write the lesson's number, for example /forget 3.\n\n${lessonsList(await store.activeLessons())}`;
    return (await store.removeLesson(teaching.id))
      ? `Removed lesson #${teaching.id}: I no longer follow it.`
      : `There is no lesson #${teaching.id} in use.`;
  }
  return lessonsList(await store.activeLessons());
}

/** What the worker reads with its settings: the lessons as one prompt block. */
async function lessonsForWorker(store = learningStore) {
  return lessonsPromptText(await store.activeLessons());
}

class ExamplesError extends Error {}

function clip(text) {
  const t = String(text || '').trim();
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) : t;
}

/** The worker's pairs, checked one by one; a bad one is dropped, not the batch. */
function cleanPairs(body) {
  if (!body || !Array.isArray(body.pairs) || body.pairs.length > MAX_PAIRS) throw new ExamplesError('pairs');
  const out = [];
  for (const p of body.pairs) {
    const chatId = String(p?.chatId ?? '');
    const ownerMessageId = String(p?.ownerMessageId ?? '');
    const saidAt = new Date(p?.saidAt);
    const recruiterText = clip(p?.recruiterText);
    const ownerReply = clip(p?.ownerReply);
    if (!CHAT_ID.test(chatId) || !MESSAGE_ID.test(ownerMessageId) || Number.isNaN(saidAt.getTime())) continue;
    if (!recruiterText || !ownerReply) continue;
    out.push({ chatId, ownerMessageId, saidAt: saidAt.toISOString(), recruiterText, ownerReply });
  }
  return out;
}

/** POST /examples: store new pairs. @returns {Promise<{added: number}>} */
async function addFromWorker(body, store = learningStore) {
  const pairs = cleanPairs(body);
  return { added: pairs.length ? await store.addExamples(pairs) : 0 };
}

/** GET /examples: what the worker searches in, and what it must never learn from. */
async function examplesForWorker(store = learningStore) {
  const [examples, summary, exclude] = await Promise.all([
    store.listExamples(), store.examplesSummary(), store.sentByAssistant(),
  ]);
  return { examples, count: summary.count, newest: summary.newest, exclude };
}

/** The messages a sent draft put in Telegram, so they are never learned from as the owner's words. */
function cleanSent(sent) {
  if (!Array.isArray(sent)) return [];
  return sent
    .map((s) => ({ chatId: String(s?.chatId ?? ''), messageId: String(s?.messageId ?? '') }))
    .filter((s) => CHAT_ID.test(s.chatId) && MESSAGE_ID.test(s.messageId))
    .slice(0, 50);
}

async function recordSent(eventId, sent, store = learningStore) {
  const clean = cleanSent(sent);
  if (clean.length) await store.recordSentIds(eventId, clean);
  return clean.length;
}

/** For the settings page: the lessons, and how many past answers it learned from. */
async function overview(store = learningStore) {
  const [lessons, examples] = await Promise.all([store.activeLessons(), store.examplesSummary()]);
  return { lessons, examples };
}

module.exports = {
  teach, lessonsForWorker, addFromWorker, examplesForWorker, recordSent, overview, cleanPairs, cleanSent, ExamplesError,
};
