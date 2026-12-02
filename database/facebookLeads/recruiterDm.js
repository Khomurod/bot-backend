'use strict';

/**
 * The leads bot in a recruiter's PRIVATE chat — database helpers.
 *
 *   leads_bot_starts           who pressed /start in the leads bot. An
 *                              administrator links a recruiter to one of these
 *                              people, never to a typed id: a bot can only
 *                              write to someone who has started it.
 *   recruiters.telegram_user_id  the linked person (one per recruiter, one
 *                              recruiter per person: a unique index).
 *   recruiter_dm_messages      a private copy of a group message, pointing at
 *                              that message's mirror row. A copy is a LINK, not
 *                              a second mirror row, so the conversation's
 *                              record stays one row per SMS.
 *
 * Re-exported by database/facebookLeads.js.
 */
const { query } = require('../pool');

function telegramId(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Remember (or refresh) a person who pressed /start. Names only; no message text. */
async function recordLeadsBotStart({ telegramUserId, firstName = null, lastName = null, username = null }) {
  const id = telegramId(telegramUserId);
  if (!id) return null;
  const res = await query(
    `INSERT INTO leads_bot_starts (telegram_user_id, first_name, last_name, username)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (telegram_user_id) DO UPDATE
       SET first_name = EXCLUDED.first_name,
           last_name = EXCLUDED.last_name,
           username = EXCLUDED.username,
           last_seen_at = NOW()
     RETURNING *`,
    [id, firstName || null, lastName || null, username || null],
  );
  return res.rows[0] || null;
}

/** Everyone who pressed /start, newest first, with the recruiter they are linked to. */
async function listLeadsBotStarts() {
  const res = await query(
    `SELECT s.telegram_user_id, s.first_name, s.last_name, s.username,
            s.started_at, s.last_seen_at,
            r.id AS recruiter_id, r.name AS recruiter_name
       FROM leads_bot_starts s
       LEFT JOIN recruiters r ON r.telegram_user_id = s.telegram_user_id
      ORDER BY s.last_seen_at DESC`,
  );
  return res.rows;
}

async function getLeadsBotStart(telegramUserId) {
  const id = telegramId(telegramUserId);
  if (!id) return null;
  const res = await query('SELECT * FROM leads_bot_starts WHERE telegram_user_id = $1', [id]);
  return res.rows[0] || null;
}

/** The recruiter a Telegram account is linked to, or null. */
async function getRecruiterByTelegramUserId(telegramUserId) {
  const id = telegramId(telegramUserId);
  if (!id) return null;
  const res = await query('SELECT * FROM recruiters WHERE telegram_user_id = $1', [id]);
  return res.rows[0] || null;
}

/** Link (a number) or unlink (null) one recruiter's Telegram. Returns the row, or null when no such recruiter. */
async function setRecruiterTelegramUser(recruiterId, telegramUserId) {
  const res = await query(
    `UPDATE recruiters SET telegram_user_id = $2, updated_at = NOW()
      WHERE id = $1 RETURNING *`,
    [recruiterId, telegramUserId == null ? null : telegramId(telegramUserId)],
  );
  return res.rows[0] || null;
}

/** Remember that a private message is a copy of a mirror row. A repeat is harmless. */
async function linkRecruiterDmMessage({ telegramChatId, telegramMessageId, mirrorId, recruiterId }) {
  await query(
    `INSERT INTO recruiter_dm_messages (telegram_chat_id, telegram_message_id, mirror_id, recruiter_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (telegram_chat_id, telegram_message_id) DO NOTHING`,
    [telegramChatId, telegramMessageId, mirrorId, recruiterId],
  );
}

/**
 * The mirror row a private message is a copy of, with `dm_recruiter_id` (whose
 * private chat it is). Null when the message is not a copy.
 */
async function getMirrorByDmMessage(telegramChatId, telegramMessageId) {
  const res = await query(
    `SELECT m.*, d.recruiter_id AS dm_recruiter_id
       FROM recruiter_dm_messages d
       JOIN facebook_lead_sms_mirrors m ON m.id = d.mirror_id
      WHERE d.telegram_chat_id = $1 AND d.telegram_message_id = $2`,
    [telegramChatId, telegramMessageId],
  );
  return res.rows[0] || null;
}

module.exports = {
  recordLeadsBotStart,
  listLeadsBotStarts,
  getLeadsBotStart,
  getRecruiterByTelegramUserId,
  setRecruiterTelegramUser,
  linkRecruiterDmMessage,
  getMirrorByDmMessage,
};
