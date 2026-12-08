'use strict';

/**
 * Recruiter Assistant: the private chats it opened itself (migration 0124),
 * read by the worker like the owner's folder for 30 days after the last
 * opening. docs/architecture/recruiter-assistant.md → Chats it opened.
 */

const { query } = require('../pool');

const KEEP_DAYS = 30;

/** An opening message was sent to this person. Safe to repeat. */
async function noteOpened(chatId, eventId = null) {
  await query(
    `INSERT INTO recruiter_assistant_opened_chats (chat_id, event_id)
     VALUES ($1::bigint, $2)
     ON CONFLICT (chat_id) DO UPDATE SET last_opened_at = NOW(), event_id = COALESCE($2, recruiter_assistant_opened_chats.event_id)`,
    [String(chatId), eventId],
  );
}

/** The chats to read now, as strings. */
async function activeChatIds(days = KEEP_DAYS) {
  const { rows } = await query(
    `SELECT chat_id FROM recruiter_assistant_opened_chats
      WHERE last_opened_at > NOW() - make_interval(days => $1)
      ORDER BY last_opened_at DESC LIMIT 500`,
    [days],
  );
  return rows.map((r) => String(r.chat_id));
}

module.exports = { KEEP_DAYS, noteOpened, activeChatIds };
