'use strict';

/**
 * Recruiter Assistant: the owner's corrections of its drafts, and the weekly
 * digest of patterns in them (migration 0127, lib/recruiterAssistant/corrections.js).
 */

const { query } = require('../pool');

const DRAFT_BEFORE_HOURS = 3;
const MAX_SERVED = 500;
const UNSENT = ['recorded', 'awaiting', 'expired', 'stale', 'rejected'];

/**
 * The app's newest draft in this chat in the hours before the owner wrote, when it was not sent
 * (a sent one in between means the owner's answer followed the app's own words).
 */
async function draftBefore(chatId, saidAt) {
  const { rows } = await query(
    `SELECT id, draft, status FROM recruiter_assistant_events
      WHERE chat_id = $1::bigint AND source IN ('chat', 'catch_up') AND action = 'reply'
        AND created_at <= $2::timestamptz AND created_at > $2::timestamptz - make_interval(hours => $3)
        AND jsonb_array_length(COALESCE(draft->'messages', '[]'::jsonb)) > 0
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [String(chatId), saidAt, DRAFT_BEFORE_HOURS],
  );
  const row = rows[0];
  return row && UNSENT.includes(row.status) ? { id: String(row.id), draft: row.draft || {} } : null;
}

/** @returns {Promise<boolean>} whether it was new */
async function add(c) {
  const { rowCount } = await query(
    `INSERT INTO recruiter_assistant_corrections
       (chat_id, owner_message_id, event_id, reply_type, said_at, situation, app_draft, owner_reply)
     VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (chat_id, owner_message_id) DO NOTHING`,
    [c.chatId, c.ownerMessageId, c.eventId || null, c.replyType || null, c.saidAt,
      String(c.situation).slice(0, 1000), String(c.appDraft).slice(0, 1000), String(c.ownerReply).slice(0, 1000)],
  );
  return rowCount > 0;
}

function shape(r) {
  return {
    chatId: String(r.chat_id), ownerMessageId: String(r.owner_message_id), saidAt: r.said_at,
    replyType: r.reply_type, situation: r.situation, appDraft: r.app_draft, ownerReply: r.owner_reply,
  };
}

/** Newest first; `since` limits them to a week for the digest. */
async function list({ since = null, limit = MAX_SERVED } = {}) {
  const { rows } = await query(
    `SELECT * FROM recruiter_assistant_corrections WHERE ($1::timestamptz IS NULL OR said_at >= $1::timestamptz)
      ORDER BY said_at DESC LIMIT $2`,
    [since, Math.max(1, Math.min(MAX_SERVED, Number(limit) || MAX_SERVED))],
  );
  return rows.map(shape);
}

async function digestMade(weekStart) {
  const { rows } = await query('SELECT 1 FROM recruiter_assistant_digests WHERE week_start = $1::date', [weekStart]);
  return rows.length > 0;
}

/** @returns {Promise<boolean>} false when this week's digest was made already */
async function markDigest(weekStart, patterns) {
  const { rowCount } = await query(
    `INSERT INTO recruiter_assistant_digests (week_start, patterns) VALUES ($1::date, $2)
     ON CONFLICT (week_start) DO NOTHING`,
    [weekStart, Math.max(0, Number(patterns) || 0)],
  );
  return rowCount > 0;
}

module.exports = { draftBefore, add, list, digestMade, markDigest, UNSENT };
