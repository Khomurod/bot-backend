'use strict';

/**
 * Recruiter Assistant paid replays (migration 0128, services/recruiterAssistant/replay.js).
 */

const { query } = require('../pool');

const MAX_BAND = 40;
const CHAT_SOURCES = ['chat', 'catch_up'];

function shape(row) {
  if (!row) return null;
  return {
    id: String(row.id), createdAt: row.created_at, status: row.status, capUsd: Number(row.cap_usd),
    cases: row.cases || [], results: row.results || null, costUsd: Number(row.cost_usd || 0), error: row.error,
    startedAt: row.started_at, finishedAt: row.finished_at,
  };
}

async function create(cases, capUsd, createdBy = null) {
  const { rows } = await query(
    `INSERT INTO recruiter_assistant_replays (cases, cap_usd, created_by) VALUES ($1::jsonb, $2, $3) RETURNING *`,
    [JSON.stringify(cases), capUsd, createdBy],
  );
  return shape(rows[0]);
}

async function get(id) {
  const { rows } = await query('SELECT * FROM recruiter_assistant_replays WHERE id = $1', [id]);
  return shape(rows[0]);
}

/** The oldest queued replay, now running; null when none. */
async function claim() {
  const { rows } = await query(
    `UPDATE recruiter_assistant_replays SET status = 'running', started_at = NOW()
      WHERE id = (SELECT id FROM recruiter_assistant_replays WHERE status = 'queued'
                   ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
  );
  return shape(rows[0]);
}

/** @returns {Promise<object|null>} null when it was not running */
async function finish(id, { results, costUsd, error = null }) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_replays SET status = $2, results = $3::jsonb, cost_usd = $4, error = $5, finished_at = NOW()
      WHERE id = $1 AND status = 'running' RETURNING *`,
    [id, error ? 'failed' : 'done', JSON.stringify(results || []), Number(costUsd) || 0, error ? String(error).slice(0, 300) : null],
  );
  return shape(rows[0]);
}

function eventShape(r) {
  return {
    eventId: String(r.id), chatId: r.chat_id ? String(r.chat_id) : null, messageIds: (r.message_ids || []).map(String),
    source: r.source, action: r.action, status: r.status,
    confidence: Number.isInteger(r.draft?.confidence) ? r.draft.confidence : null,
  };
}

/** A past decision by its notice in the owner's chat (or by its id). */
async function findEvent({ notice = null, eventId = null }) {
  const { rows } = await query(
    `SELECT id, chat_id, message_ids, source, action, status, draft FROM recruiter_assistant_events
      WHERE ($1::bigint IS NOT NULL AND owner_message_id = $1::bigint) OR ($2::bigint IS NOT NULL AND id = $2::bigint)
      ORDER BY id LIMIT 1`,
    [notice, eventId],
  );
  return rows[0] ? eventShape(rows[0]) : null;
}

/**
 * A past decision by when its notice reached the owner and the chat's title: the notice ids in the
 * owner's own Telegram are not the bot's ids the hub keeps. The event made in the 3 minutes before.
 */
async function findEventAt(at, chatTitle) {
  const { rows } = await query(
    `SELECT id, chat_id, message_ids, source, action, status, draft FROM recruiter_assistant_events
      WHERE created_at BETWEEN $1::timestamptz - INTERVAL '3 minutes' AND $1::timestamptz + INTERVAL '30 seconds'
        AND chat_title = $2
      ORDER BY ABS(EXTRACT(EPOCH FROM created_at - $1::timestamptz)), id LIMIT 1`,
    [at, chatTitle],
  );
  return rows[0] ? eventShape(rows[0]) : null;
}

/** The conversation replies of a certainty band between two days, oldest first. */
async function band({ from, to, min, max }) {
  const { rows } = await query(
    `SELECT id, chat_id, message_ids, source, action, status, draft FROM recruiter_assistant_events
      WHERE source = ANY($1::text[]) AND action = 'reply' AND chat_id IS NOT NULL
        AND created_at >= $2::date AND created_at < $3::date + 1
        AND (draft->>'confidence') ~ '^[0-9]+$' AND (draft->>'confidence')::int BETWEEN $4 AND $5
      ORDER BY id LIMIT $6`,
    [CHAT_SOURCES, from, to, min, max, MAX_BAND],
  );
  return rows.map(eventShape);
}

module.exports = { create, get, claim, finish, findEvent, findEventAt, band, MAX_BAND };
