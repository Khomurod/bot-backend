'use strict';

/**
 * Recruiter Assistant earned trust per simple reply type (migration 0127,
 * lib/recruiterAssistant/trust.js): how many of its drafts in a row the owner
 * approved with ✅.
 */

const { query } = require('../pool');
const { SIMPLE_TYPES } = require('../../lib/recruiterAssistant/trust');

/** @returns {Promise<Object<string, number>>} reply type → approvals in a row */
async function streaks() {
  const { rows } = await query('SELECT reply_type, streak FROM recruiter_assistant_trust');
  const out = {};
  for (const r of rows) out[r.reply_type] = Number(r.streak) || 0;
  return out;
}

/** One more ✅ in a row for a simple type. */
async function approved(replyType) {
  if (!SIMPLE_TYPES.includes(replyType)) return;
  await query(
    `INSERT INTO recruiter_assistant_trust (reply_type, streak, approved, updated_at) VALUES ($1, 1, 1, NOW())
     ON CONFLICT (reply_type) DO UPDATE SET streak = recruiter_assistant_trust.streak + 1,
       approved = recruiter_assistant_trust.approved + 1, reset_reason = NULL, updated_at = NOW()`,
    [replyType],
  );
}

/** Back to 0: a ✖, or the owner answered the chat differently. */
async function reset(replyType, reason) {
  if (!SIMPLE_TYPES.includes(replyType)) return;
  await query(
    `INSERT INTO recruiter_assistant_trust (reply_type, streak, reset_reason, updated_at) VALUES ($1, 0, $2, NOW())
     ON CONFLICT (reply_type) DO UPDATE SET streak = 0, reset_reason = EXCLUDED.reset_reason, updated_at = NOW()`,
    [replyType, String(reason || '').slice(0, 120)],
  );
}

module.exports = { streaks, approved, reset };
