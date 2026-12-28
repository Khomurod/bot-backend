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
    status: row.status || 'recorded',
    autoApproved: Boolean(row.auto_approved),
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

/**
 * What the models decided and cost over the last `days` (migration 0122): per
 * final model; the cascade's tiers (where decisions settled); and the trial
 * (how often Haiku alone would have been enough and agreed, what it cost, and
 * the cost the cascade would have had: Haiku, plus the chosen model only
 * where Haiku would not have settled; Opus not counted).
 */
async function modelStats(days = 7) {
  const n = Math.max(1, Math.min(90, Number(days) || 7));
  const since = 'created_at > NOW() - make_interval(days => $1)';
  const [byModel, tiers, trial] = await Promise.all([
    query(
      `SELECT model, COUNT(*)::int AS decisions, COALESCE(SUM(cost_usd), 0)::float AS cost
         FROM recruiter_assistant_events WHERE ${since} AND model IS NOT NULL
        GROUP BY model ORDER BY cost DESC`,
      [n],
    ),
    query(
      `SELECT jsonb_array_length(draft->'tiers')::int AS tiers, COUNT(*)::int AS decisions,
              COALESCE(SUM(cost_usd), 0)::float AS cost
         FROM recruiter_assistant_events
        WHERE ${since} AND jsonb_typeof(draft->'tiers') = 'array'
        GROUP BY 1 ORDER BY 1`,
      [n],
    ),
    query(
      `SELECT COUNT(*)::int AS compared,
              COUNT(*) FILTER (WHERE (draft->'trial'->>'stands')::boolean)::int AS haiku_alone,
              COUNT(*) FILTER (WHERE (draft->'trial'->>'stands')::boolean AND (draft->'trial'->>'agrees')::boolean)::int AS haiku_alone_agreed,
              COALESCE(SUM((draft->'trial'->>'costUsd')::numeric), 0)::float AS haiku_cost,
              COALESCE(SUM(cost_usd - COALESCE((draft->'trial'->>'costUsd')::numeric, 0)), 0)::float AS chosen_cost,
              COALESCE(SUM(CASE WHEN (draft->'trial'->>'stands')::boolean THEN 0
                                ELSE cost_usd - COALESCE((draft->'trial'->>'costUsd')::numeric, 0) END), 0)::float AS escalated_cost
         FROM recruiter_assistant_events
        WHERE ${since} AND jsonb_typeof(draft->'trial') = 'object'`,
      [n],
    ),
  ]);
  const t = trial.rows[0] || {};
  return {
    days: n,
    byModel: byModel.rows.map((r) => ({ model: r.model, decisions: r.decisions, costUsd: Number(r.cost) })),
    cascade: tiers.rows.map((r) => ({ tiers: r.tiers, decisions: r.decisions, costUsd: Number(r.cost) })),
    trial: {
      compared: t.compared || 0,
      haikuAlone: t.haiku_alone || 0,
      haikuAloneAgreed: t.haiku_alone_agreed || 0,
      haikuCostUsd: Number(t.haiku_cost || 0),
      chosenCostUsd: Number(t.chosen_cost || 0),
      estimatedCascadeCostUsd: Number(t.haiku_cost || 0) + Number(t.escalated_cost || 0),
    },
  };
}

// 9 December 2026: a driver whose first draft had expired ("Too late", nothing sent) was folded as
// "already offered" when he was posted again, and lost a second time. Only an opening that went out,
// is still waiting or on its way, was turned down by the owner, or was told to the owner as a
// question (`recorded` and notified) counts; an expired, failed, stale or never-told one does not.
const OFFERED = `(status IN ('sent', 'awaiting', 'approved', 'sending', 'rejected')
                  OR (status = 'recorded' AND owner_notified_at IS NOT NULL))`;

/**
 * The first opening offered in the last `hours` for the same post (same author,
 * same words) or the same driver (lib/recruiterAssistant/repeats.js), or null.
 * One already folded as a repeat does not count: it was never offered; nor
 * one that expired or failed (`OFFERED`).
 */
async function findRecentOpener({ authorId = null, postKey = null, driverKey = null, hours = 24 }) {
  if (!(authorId && postKey) && !driverKey) return null;
  const { rows } = await query(
    `SELECT id, chat_title, draft->>'message_id' AS message_id
       FROM recruiter_assistant_events
      WHERE created_at > NOW() - make_interval(hours => $4::int)
        AND source IN ('scan', 'catch_up') AND action IN ('reply', 'ask_owner') AND ${OFFERED}
        AND draft ? 'message_id'
        AND ((draft->>'author_id' = $1 AND draft->>'post_key' = $2) OR draft->>'driver_key' = $3)
      ORDER BY created_at, id
      LIMIT 1`,
    [authorId, postKey, driverKey, Math.max(1, Math.min(168, Number(hours) || 24))],
  );
  const r = rows[0];
  return r ? { id: String(r.id), chatTitle: r.chat_title, messageId: r.message_id ? Number(r.message_id) : null } : null;
}

/**
 * The openings actually sent to this post author in the last `days`, newest
 * first (lib/recruiterAssistant/repeats.js → authorVerdict): "already written
 * to" means a message went out.
 */
async function recentOpenersTo(authorId, days = 7) {
  if (!authorId) return [];
  const { rows } = await query(
    `SELECT id, chat_title, created_at, draft->>'message_id' AS message_id, draft->>'driver_key' AS driver_key
       FROM recruiter_assistant_events
      WHERE created_at > NOW() - make_interval(days => $2::int)
        AND source IN ('scan', 'catch_up') AND action IN ('reply', 'ask_owner') AND status = 'sent'
        AND draft ? 'message_id' AND draft->>'author_id' = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 10`,
    [String(authorId), Math.max(1, Math.min(30, Number(days) || 7))],
  );
  return rows.map((r) => ({
    id: String(r.id),
    chatTitle: r.chat_title,
    createdAt: r.created_at,
    messageId: r.message_id ? Number(r.message_id) : null,
    driverKey: r.driver_key || null,
  }));
}

/** Openings that went out, or are on their way, since midnight today in `timezone` (OPENERS_PER_DAY). */
async function openersToday(timezone) {
  const { rows } = await query(
    `SELECT COUNT(*)::int AS n
       FROM recruiter_assistant_events
      WHERE created_at >= (date_trunc('day', NOW() AT TIME ZONE $1) AT TIME ZONE $1)
        AND source IN ('scan', 'catch_up') AND status IN ('sent', 'approved', 'sending') AND draft ? 'message_id'`,
    [timezone],
  );
  return rows[0]?.n || 0;
}

/** Whether the owner was told a "Needs you" about this chat in the last `minutes` (another event than `exceptId`). */
async function askedRecently(chatId, exceptId, minutes = 15) {
  const { rows } = await query(
    `SELECT 1 FROM recruiter_assistant_events
      WHERE chat_id = $1::bigint AND id <> $2::bigint AND action = 'ask_owner'
        AND owner_notified_at > NOW() - make_interval(mins => $3::int)
        AND NOT COALESCE(draft ? 'message_id', false)
      LIMIT 1`,
    [chatId, exceptId, Math.max(1, Math.min(120, Number(minutes) || 15))],
  );
  return rows.length > 0;
}

/** The owner got the notice; where it is, so a "Needs you" can be reminded as a reply to it. */
async function markOwnerNotified(id, ownerChatId = null, ownerMessageId = null) {
  await query(
    `UPDATE recruiter_assistant_events
        SET owner_notified_at = NOW(), owner_chat_id = COALESCE($2::bigint, owner_chat_id),
            owner_message_id = COALESCE($3::bigint, owner_message_id)
      WHERE id = $1`,
    [id, ownerChatId ? String(ownerChatId) : null, ownerMessageId ?? null],
  );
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

/**
 * Where the app built the HIRING post `cardId` (migrations 0123, 0127): the chat the documents came
 * from, found by the messages it put in the HIRING chat. @returns {Promise<{chatId, messageIds}|null>}
 */
async function hiringSource(hiringChatId, cardId) {
  const { rows } = await query(
    `SELECT draft FROM recruiter_assistant_events
      WHERE draft ? 'hiring' AND sent_message_ids @> $1::jsonb ORDER BY id DESC LIMIT 1`,
    [JSON.stringify([{ chatId: String(hiringChatId), messageId: String(cardId) }])],
  );
  const h = rows[0]?.draft?.hiring;
  if (!h || !/^-?\d{1,20}$/.test(String(h.from_chat || ''))) return null;
  const ids = (Array.isArray(h.groups) ? h.groups.flat() : []).map(String).filter((i) => /^\d{1,18}$/.test(i));
  return { chatId: String(h.from_chat), messageIds: ids.slice(0, 20) };
}

module.exports = {
  hiringSource,
  recordEvent,
  findRecentOpener,
  openersToday,
  recentOpenersTo,
  askedRecently,
  markOwnerNotified,
  listRecent,
  spentToday,
  modelStats,
};
