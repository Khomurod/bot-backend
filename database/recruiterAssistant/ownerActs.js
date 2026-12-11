'use strict';

/**
 * Recruiter Assistant: what the owner may act on in words (11 December 2026,
 * docs/architecture/recruiter-assistant-talk.md): the drafts waiting for ✅, and the
 * messages the app itself sent (their ids are kept on the event that sent them,
 * `sent_message_ids`, migration 0120). Every move is a conditional UPDATE, as in
 * approvals.js, so a retried request changes nothing twice.
 */

const { query } = require('../pool');

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The drafts waiting for ✅, newest first: what "send the April draft" may name. */
async function waiting(limit = 20) {
  const { rows } = await query(
    `SELECT id, chat_id, chat_title, created_at, source, action, draft FROM recruiter_assistant_events
      WHERE status = 'awaiting' ORDER BY created_at DESC, id DESC LIMIT $1`,
    [Math.max(1, Math.min(50, Number(limit) || 20))],
  );
  return rows.map((r) => ({
    id: String(r.id),
    chat: clip(r.chat_title, 80),
    chatId: r.chat_id ? String(r.chat_id) : null,
    since: r.created_at,
    source: r.source,
    action: r.action,
    messages: (r.draft?.messages || []).map((m) => clip(m, 200)),
    hiring: Boolean(r.draft?.hiring),
  }));
}

/** Messages the app sent in the last `hours`, newest first, one row per Telegram message. */
async function recentSent(limit = 30, hours = 48) {
  const { rows } = await query(
    `SELECT * FROM (
       SELECT DISTINCT ON (s->>'chatId', s->>'messageId')
              e.chat_id, e.chat_title, e.sent_at, e.draft, s->>'chatId' AS sent_chat, s->>'messageId' AS message_id
         FROM recruiter_assistant_events e, jsonb_array_elements(e.sent_message_ids) s
        WHERE e.status = 'sent' AND jsonb_typeof(e.sent_message_ids) = 'array'
          AND e.sent_at > NOW() - make_interval(hours => $2)
        ORDER BY s->>'chatId', s->>'messageId', e.sent_at DESC) x
      ORDER BY sent_at DESC, message_id::bigint DESC
      LIMIT $1`,
    [Math.max(1, Math.min(100, Number(limit) || 30)), hours],
  );
  return rows.map((r) => ({
    ref: `${r.sent_chat}:${r.message_id}`,
    chat: String(r.sent_chat) === String(r.chat_id) ? clip(r.chat_title, 80) : `chat ${r.sent_chat}`,
    sentAt: r.sent_at,
    words: clip((r.draft?.messages || []).join(' / '), 160),
  }));
}

/** Whether every one of these messages in this chat was sent by the app (not typed by the owner). */
async function allSentByApp(chatId, messageIds) {
  const ids = [...new Set((messageIds || []).map(String))];
  if (!ids.length) return false;
  const { rows } = await query(
    `SELECT COUNT(DISTINCT s->>'messageId')::int AS n
       FROM recruiter_assistant_events e, jsonb_array_elements(e.sent_message_ids) s
      WHERE jsonb_typeof(e.sent_message_ids) = 'array' AND s->>'chatId' = $1 AND s->>'messageId' = ANY($2::text[])`,
    [String(chatId), ids],
  );
  return rows[0]?.n === ids.length;
}

/**
 * The owner rewrote a waiting draft in words and said to send it: its messages are replaced and it is
 * approved, once, while it still waits and is not too old. @returns the moved row or null
 */
async function editAndApprove(id, messages, approvalMinutes) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_events
        SET draft = jsonb_set(draft, '{messages}', $2::jsonb) || '{"edited_by_owner": true}'::jsonb,
            status = 'approved', decided_at = NOW()
      WHERE id = $1 AND status = 'awaiting' AND created_at >= NOW() - make_interval(mins => $3)
        AND draft IS NOT NULL AND NOT (draft ? 'hiring')
      RETURNING id`,
    [id, JSON.stringify(messages), approvalMinutes],
  );
  return rows[0] ? String(rows[0].id) : null;
}

module.exports = { waiting, recentSent, allSentByApp, editAndApprove };
