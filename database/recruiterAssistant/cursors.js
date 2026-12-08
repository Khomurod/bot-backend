'use strict';

/**
 * Recruiter Assistant cursors — the newest message handled per chat.
 *
 * A cursor only ever moves FORWARD (`GREATEST`): a late or retried request
 * from the worker can never make it answer a message twice. A chat with no
 * cursor is new to the worker, which then starts at its newest message so
 * history is never answered (docs/architecture/recruiter-assistant.md).
 */

const { query } = require('../pool');

/** @returns {Promise<Object<string, string>>} chat id → last message id, both as text */
async function getCursors() {
  const { rows } = await query('SELECT chat_id, last_message_id FROM recruiter_assistant_cursors');
  const out = {};
  for (const row of rows) out[String(row.chat_id)] = String(row.last_message_id);
  return out;
}

/** @returns {Promise<string>} the cursor after the move (unchanged if it was already further) */
async function advanceCursor(chatId, lastMessageId) {
  const { rows } = await query(
    `INSERT INTO recruiter_assistant_cursors (chat_id, last_message_id, updated_at)
     VALUES ($1::bigint, $2::bigint, NOW())
     ON CONFLICT (chat_id) DO UPDATE
        SET last_message_id = GREATEST(recruiter_assistant_cursors.last_message_id, EXCLUDED.last_message_id),
            updated_at = NOW()
     RETURNING last_message_id`,
    [String(chatId), String(lastMessageId)],
  );
  return String(rows[0].last_message_id);
}

module.exports = { getCursors, advanceCursor };
