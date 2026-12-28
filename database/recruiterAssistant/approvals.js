'use strict';

/**
 * Recruiter Assistant "Ask me first" (migration 0116): a decision's way from
 * the owner's ✅ to Telegram. docs/architecture/recruiter-assistant.md → Stage 3.
 *
 * EVERY MOVE IS A CONDITIONAL UPDATE on `status`, so a double press, a
 * redelivered callback or a retried worker request changes nothing twice:
 *   awaiting → approved | rejected | expired     (the owner's press, or time)
 *   recorded → approved                          (stage 4: sure enough to send by itself)
 *   approved → sending                           (one worker claim per row)
 *   sending  → sent | failed | stale             (what happened)
 */

const { query } = require('../pool');

function shape(row) {
  if (!row) return null;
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
    status: row.status,
    ownerChatId: row.owner_chat_id ? String(row.owner_chat_id) : null,
    ownerMessageId: row.owner_message_id ? Number(row.owner_message_id) : null,
    decidedAt: row.decided_at,
    sentAt: row.sent_at,
    sendError: row.send_error,
    autoApproved: Boolean(row.auto_approved),
  };
}

async function getEvent(id) {
  const { rows } = await query('SELECT * FROM recruiter_assistant_events WHERE id = $1', [id]);
  return shape(rows[0]);
}

/** The owner was shown this draft with the buttons. */
async function markAwaiting(id, ownerChatId, ownerMessageId) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET status = 'awaiting', owner_chat_id = $2::bigint, owner_message_id = $3
      WHERE id = $1 AND status = 'recorded'
      RETURNING *`,
    [id, String(ownerChatId), ownerMessageId],
  );
  return shape(rows[0]);
}

/**
 * Stage 4 (migration 0121): the model was sure enough, so the decision is
 * approved without the owner's ✅. Only a just-recorded row moves, once. The
 * owner's notice (when it arrived) is kept so it can say what happened.
 */
async function approveAutomatically(id, ownerChatId, ownerMessageId) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET status = 'approved', decided_at = NOW(), auto_approved = TRUE,
            owner_chat_id = $2::bigint, owner_message_id = $3
      WHERE id = $1 AND status = 'recorded'
      RETURNING *`,
    [id, ownerChatId ? String(ownerChatId) : null, ownerMessageId ?? null],
  );
  return shape(rows[0]);
}

/**
 * The owner's press. Only an `awaiting` row moves; one older than
 * `approvalMinutes` becomes `expired` instead of approved.
 * @returns {Promise<object|null>} the row after the move, null when it had already moved
 */
async function decide(id, approve, approvalMinutes) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET status = CASE WHEN created_at < NOW() - make_interval(mins => $3) THEN 'expired'
                          WHEN $2 THEN 'approved' ELSE 'rejected' END,
            decided_at = NOW()
      WHERE id = $1 AND status = 'awaiting'
      RETURNING *`,
    [id, Boolean(approve), Number(approvalMinutes)],
  );
  return shape(rows[0]);
}

/**
 * Drafts nobody answered in time, and approvals no worker picked up in time
 * (it was off): a draft that old is no longer what the owner approved.
 * @returns the rows, so their buttons can be taken off.
 */
async function expireOld(approvalMinutes) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET status = 'expired', decided_at = NOW()
      WHERE (status = 'awaiting' AND created_at < NOW() - make_interval(mins => $1))
         OR (status = 'approved' AND decided_at < NOW() - make_interval(mins => $1))
      RETURNING *`,
    [Number(approvalMinutes)],
  );
  return rows.map(shape);
}

/**
 * Drafts waiting for the owner's ✅ longer than `minutes` (but not longer than
 * `withinMinutes`: an old one is not reminded) and never reminded (migration
 * 0126), marked reminded in the same move, so each is reminded once. Only
 * those whose notice arrived: the reminder is a reply to it.
 */
async function dueForReminder(minutes, withinMinutes = 60) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET reminded_at = NOW()
      WHERE status = 'awaiting' AND reminded_at IS NULL AND owner_message_id IS NOT NULL
        AND created_at < NOW() - make_interval(mins => $1::int)
        AND created_at > NOW() - make_interval(mins => $2::int)
      RETURNING *`,
    [Number(minutes), Number(withinMinutes)],
  );
  return rows.map(shape);
}

/**
 * The "Needs you" notices about a conversation (no draft to send, so no ✅)
 * that still have no answer after `minutes`, each marked reminded in the same
 * move (28 December 2026: 9 of 82 were never answered). Still open means: the
 * owner's account wrote nothing in the chat since (the chat's cursor is not
 * past the last message of its decisions: anything the account sends moves
 * it), no later draft of the chat waits or is on its way, and no later notice
 * asked again.
 */
async function questionsDue(minutes, withinMinutes = 60) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events AS e
        SET reminded_at = NOW()
      WHERE e.action = 'ask_owner' AND e.outcome = 'decided' AND e.status = 'recorded'
        AND e.source IN ('chat', 'catch_up') AND NOT COALESCE(e.draft ? 'message_id', false)
        AND e.reminded_at IS NULL AND e.owner_message_id IS NOT NULL
        AND e.created_at < NOW() - make_interval(mins => $1::int)
        AND e.created_at > NOW() - make_interval(mins => $2::int)
        AND NOT EXISTS (
          SELECT 1 FROM recruiter_assistant_events l
           WHERE l.chat_id = e.chat_id AND l.id > e.id AND l.source IN ('chat', 'catch_up')
             AND (l.status IN ('awaiting', 'approved', 'sending')
                  OR (l.action = 'ask_owner' AND l.owner_message_id IS NOT NULL)))
        AND NOT EXISTS (
          SELECT 1 FROM recruiter_assistant_cursors c
           WHERE c.chat_id = e.chat_id AND c.last_message_id > (
             SELECT COALESCE(MAX(m), 0) FROM recruiter_assistant_events l, unnest(l.message_ids) AS m
              WHERE l.chat_id = e.chat_id AND l.id >= e.id AND l.source IN ('chat', 'catch_up')))
      RETURNING e.*`,
    [Number(minutes), Number(withinMinutes)],
  );
  return rows.map(shape);
}

/**
 * A conversation's drafts still waiting for ✅ that are no longer what the
 * chat needs (9 December 2026: three near-identical drafts for one burst of
 * messages, and drafts still reminded after the owner had answered): those
 * older than `newerThanId` (a newer draft for the chat was just recorded), or
 * those answering messages before `ownerMessageId` (the owner wrote it in the
 * chat). They become `stale`, so they are never sent and never reminded.
 * Never an opening to a post's author, never the owner's own command.
 */
async function supersedeInChat(chatId, { newerThanId = null, ownerMessageId = null } = {}) {
  if (!newerThanId && !ownerMessageId) return [];
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET status = 'stale', decided_at = NOW()
      WHERE status = 'awaiting' AND chat_id = $1::bigint AND source IN ('chat', 'catch_up')
        AND NOT COALESCE(draft ? 'message_id', false) AND NOT COALESCE(draft ? 'hiring', false)
        AND ($2::bigint IS NULL OR id < $2::bigint)
        AND ($3::bigint IS NULL OR COALESCE((SELECT MAX(m) FROM unnest(message_ids) AS m), 0) < $3::bigint)
      RETURNING *`,
    [String(chatId), newerThanId ? String(newerThanId) : null, ownerMessageId ? String(ownerMessageId) : null],
  );
  return rows.map(shape);
}

/** Decisions sent in the last hour (the owner's hourly cap). */
async function sentLastHour() {
  const { rows } = await query(
    "SELECT COUNT(*)::int AS n FROM recruiter_assistant_events WHERE status = 'sent' AND sent_at > NOW() - INTERVAL '1 hour'",
  );
  return rows[0]?.n || 0;
}

/**
 * Claim up to `limit` approved rows for the worker, oldest approval first.
 * SKIP LOCKED + the status move make a row claimable exactly once.
 */
async function claimApproved(limit) {
  const n = Math.max(0, Math.min(10, Number(limit) || 0));
  if (!n) return [];
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET status = 'sending', claimed_at = NOW()
      WHERE id IN (
        SELECT id FROM recruiter_assistant_events
         WHERE status = 'approved'
         ORDER BY decided_at, id
         LIMIT $1
         FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [n],
  );
  return rows.map(shape);
}

/** What the worker did with a claimed row. Only a `sending` row moves. */
async function finishSend(id, outcome, error = null) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET status = $2,
            sent_at = CASE WHEN $2 = 'sent' THEN NOW() ELSE sent_at END,
            send_error = $3
      WHERE id = $1 AND status = 'sending'
      RETURNING *`,
    [id, outcome, error ? String(error).slice(0, 300) : null],
  );
  return shape(rows[0]);
}

/**
 * Rows a stopped worker left `sending` for too long are given back to the
 * owner as `failed`: it is unknown whether they went out, so they are never
 * sent again by themselves.
 */
async function failAbandoned(minutes = 15) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET status = 'failed', send_error = 'the worker stopped while sending; check the chat'
      WHERE status = 'sending' AND claimed_at < NOW() - make_interval(mins => $1)
      RETURNING *`,
    [minutes],
  );
  return rows.map(shape);
}

module.exports = {
  getEvent,
  markAwaiting,
  approveAutomatically,
  decide,
  expireOld,
  dueForReminder,
  questionsDue,
  supersedeInChat,
  sentLastHour,
  claimApproved,
  finishSend,
  failAbandoned,
};
