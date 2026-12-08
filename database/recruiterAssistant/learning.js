'use strict';

/**
 * Recruiter Assistant learning (migration 0120): the owner's /learn lessons,
 * and the "recruiter wrote → owner answered" examples read from the owner's
 * own chats. docs/architecture/recruiter-assistant.md → Learning.
 */

const { query } = require('../pool');

const MAX_LESSONS = 100;
const MAX_EXAMPLES_SERVED = 3000;

function shapeLesson(row) {
  return { id: String(row.id), createdAt: row.created_at, source: row.source, text: row.text, context: row.context, active: row.active };
}

async function addLesson(source, text, context = null) {
  const { rows } = await query(
    `INSERT INTO recruiter_assistant_lessons (source, text, context) VALUES ($1, $2, $3) RETURNING *`,
    [source, String(text).slice(0, 2000), context ? String(context).slice(0, 1500) : null],
  );
  return shapeLesson(rows[0]);
}

/** The active lessons, oldest first (a newer lesson is read after, and wins). */
async function activeLessons() {
  const { rows } = await query(
    `SELECT * FROM (
       SELECT * FROM recruiter_assistant_lessons WHERE active ORDER BY created_at DESC, id DESC LIMIT $1
     ) l ORDER BY created_at, id`,
    [MAX_LESSONS],
  );
  return rows.map(shapeLesson);
}

/** @returns {Promise<boolean>} whether a lesson was switched off */
async function removeLesson(id) {
  const { rowCount } = await query('UPDATE recruiter_assistant_lessons SET active = FALSE WHERE id = $1 AND active', [id]);
  return rowCount > 0;
}

/**
 * Store pairs the worker read; one per answer message, so a chat read again
 * adds nothing twice. @returns {Promise<number>} how many were new
 */
async function addExamples(pairs) {
  let added = 0;
  for (const p of pairs) {
    const { rowCount } = await query(
      `INSERT INTO recruiter_assistant_examples (chat_id, owner_message_id, said_at, recruiter_text, owner_reply)
       VALUES ($1::bigint, $2::bigint, $3, $4, $5)
       ON CONFLICT (chat_id, owner_message_id) DO NOTHING`,
      [p.chatId, p.ownerMessageId, p.saidAt, p.recruiterText, p.ownerReply],
    );
    added += rowCount || 0;
  }
  return added;
}

/** Everything the worker searches in, newest first. */
async function listExamples(limit = MAX_EXAMPLES_SERVED) {
  const { rows } = await query(
    `SELECT chat_id, owner_message_id, said_at, recruiter_text, owner_reply
       FROM recruiter_assistant_examples ORDER BY said_at DESC LIMIT $1`,
    [Math.max(1, Math.min(MAX_EXAMPLES_SERVED, Number(limit) || MAX_EXAMPLES_SERVED))],
  );
  return rows.map((r) => ({
    chatId: String(r.chat_id), ownerMessageId: String(r.owner_message_id), saidAt: r.said_at,
    recruiterText: r.recruiter_text, ownerReply: r.owner_reply,
  }));
}

async function examplesSummary() {
  const { rows } = await query(
    'SELECT COUNT(*)::int AS n, MAX(created_at) AS last_added, MAX(said_at) AS newest FROM recruiter_assistant_examples',
  );
  return { count: rows[0]?.n || 0, lastAdded: rows[0]?.last_added || null, newest: rows[0]?.newest || null };
}

/** The messages the assistant itself sent: never learned from as the owner's words. */
async function sentByAssistant() {
  const { rows } = await query(
    `SELECT chat_id, sent_message_ids FROM recruiter_assistant_events
      WHERE sent_message_ids IS NOT NULL AND created_at > NOW() - INTERVAL '400 days'`,
  );
  const out = [];
  for (const r of rows) {
    for (const item of Array.isArray(r.sent_message_ids) ? r.sent_message_ids : []) {
      if (item && item.chatId && item.messageId) out.push(`${item.chatId}:${item.messageId}`);
    }
  }
  return out;
}

async function recordSentIds(eventId, sent) {
  await query(
    'UPDATE recruiter_assistant_events SET sent_message_ids = $2::jsonb WHERE id = $1',
    [eventId, JSON.stringify(sent.slice(0, 50))],
  );
}

module.exports = {
  MAX_LESSONS,
  addLesson,
  activeLessons,
  removeLesson,
  addExamples,
  listExamples,
  examplesSummary,
  sentByAssistant,
  recordSentIds,
};
