'use strict';

/**
 * Recruiter Assistant decisions — one row per decision (or skip worth knowing
 * about). docs/architecture/recruiter-assistant.md → Records and retention.
 *
 * `event_key` is made by the worker for each decision, so a request it retries
 * is recorded once and the owner is told once (`inserted` is false the second
 * time). Spend is the sum of `cost_usd` since midnight in the settings' zone.
 */

const { query } = require('../pool');

const RETENTION_DAYS = 90;
const MAX_TEXT = 4000;

function clip(value, max = MAX_TEXT) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function shape(row) {
  return {
    id: String(row.id),
    createdAt: row.created_at,
    mode: row.mode,
    source: row.source,
    chatId: row.chat_id ? String(row.chat_id) : null,
    chatTitle: row.chat_title,
    messageIds: (row.message_ids || []).map(String),
    outcome: row.outcome,
    action: row.action,
    draft: row.draft,
    reason: row.reason,
    model: row.model,
    costUsd: Number(row.cost_usd || 0),
    ownerNotifiedAt: row.owner_notified_at,
  };
}

/**
 * @param {object} e already validated by the caller (services/recruiterAssistant/events.js)
 * @returns {Promise<{inserted: boolean, event: object|null}>}
 */
async function recordEvent(e) {
  const { rows } = await query(
    `INSERT INTO recruiter_assistant_events
       (event_key, mode, source, chat_id, chat_title, message_ids, outcome, action, draft, reason,
        model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
     VALUES ($1, $2, $3, $4::bigint, $5, $6::bigint[], $7, $8, $9::jsonb, $10,
             $11, $12, $13, $14, $15, $16)
     ON CONFLICT (event_key) DO NOTHING
     RETURNING *`,
    [
      e.eventKey, e.mode, e.source, e.chatId, clip(e.chatTitle, 200), e.messageIds || [],
      e.outcome, e.action || null, e.draft ? JSON.stringify(e.draft) : null, clip(e.reason, 1000),
      e.model || null, e.inputTokens || 0, e.outputTokens || 0,
      e.cacheReadTokens || 0, e.cacheWriteTokens || 0, e.costUsd || 0,
    ],
  );
  return { inserted: Boolean(rows[0]), event: rows[0] ? shape(rows[0]) : null };
}

async function markOwnerNotified(id) {
  await query('UPDATE recruiter_assistant_events SET owner_notified_at = NOW() WHERE id = $1', [id]);
}

async function listRecent(limit = 50) {
  const n = Math.max(1, Math.min(200, Number(limit) || 50));
  const { rows } = await query(
    'SELECT * FROM recruiter_assistant_events ORDER BY created_at DESC, id DESC LIMIT $1',
    [n],
  );
  return rows.map(shape);
}

/** Dollars spent on the model since midnight today in `timezone`. */
async function spentToday(timezone) {
  const { rows } = await query(
    `SELECT COALESCE(SUM(cost_usd), 0) AS spent
       FROM recruiter_assistant_events
      WHERE created_at >= (date_trunc('day', NOW() AT TIME ZONE $1) AT TIME ZONE $1)`,
    [timezone],
  );
  return Number(rows[0]?.spent || 0);
}

/** The hourly retention pass: decisions older than RETENTION_DAYS. */
async function pruneOldEvents(days = RETENTION_DAYS) {
  const { rowCount } = await query(
    "DELETE FROM recruiter_assistant_events WHERE created_at < NOW() - make_interval(days => $1)",
    [days],
  );
  return rowCount || 0;
}

module.exports = {
  RETENTION_DAYS,
  recordEvent,
  markOwnerNotified,
  listRecent,
  spentToday,
  pruneOldEvents,
};
