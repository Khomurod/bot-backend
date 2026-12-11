'use strict';

/**
 * Recruiter Assistant: the owner's conversation with the assistant
 * (migration 0118). docs/architecture/recruiter-assistant.md → Talking to the assistant.
 *
 * An owner's message is claimed by the worker once (pending → working, SKIP
 * LOCKED) and answered once; a proposal is decided once (proposed → applied |
 * rejected | expired). Every move is a conditional UPDATE.
 */

const { query } = require('../pool');

function shape(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    createdAt: row.created_at,
    channel: row.channel,
    role: row.role,
    text: row.text,
    status: row.status,
    replyTo: row.reply_to ? String(row.reply_to) : null,
    proposal: row.proposal || null,
    proposalStatus: row.proposal_status || null,
    decidedAt: row.decided_at || null,
    botMessageId: row.bot_message_id ? Number(row.bot_message_id) : null,
    // Migration 0123: what the owner was answering, and a question's buttons.
    context: row.context || null,
    choices: Array.isArray(row.choices) ? row.choices : null,
    chosen: Number.isInteger(row.chosen) ? row.chosen : null,
  };
}

async function addOwnerMessage(channel, text, context = null) {
  const { rows } = await query(
    `INSERT INTO recruiter_assistant_messages (channel, role, text, status, context)
     VALUES ($1, 'owner', $2, 'pending', $3) RETURNING *`,
    [channel, String(text).slice(0, 8000), context ? String(context).slice(0, 1500) : null],
  );
  return shape(rows[0]);
}

/** Claim up to `limit` pending owner messages for the worker, oldest first. */
async function claimPending(limit = 3) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_messages SET status = 'working'
      WHERE id IN (
        SELECT id FROM recruiter_assistant_messages
         WHERE role = 'owner' AND status = 'pending'
         ORDER BY created_at, id
         LIMIT $1
         FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [Math.max(1, Math.min(10, Number(limit) || 3))],
  );
  return rows.map(shape);
}

/**
 * The assistant's answer to one claimed owner message. Only a `working`
 * message is answered, so a retried request adds nothing.
 * @returns {Promise<object|null>} the answer row, null when it was already answered
 */
async function answer(ownerMessageId, text, proposal = null, choices = null) {
  const { rows: owner } = await query(
    `UPDATE recruiter_assistant_messages SET status = 'answered'
      WHERE id = $1 AND role = 'owner' AND status = 'working'
      RETURNING *`,
    [ownerMessageId],
  );
  if (!owner[0]) return null;
  const { rows } = await query(
    `INSERT INTO recruiter_assistant_messages (channel, role, text, reply_to, proposal, proposal_status, choices)
     VALUES ($1, 'assistant', $2, $3, $4::jsonb, $5, $6::jsonb) RETURNING *`,
    [owner[0].channel, String(text).slice(0, 8000), ownerMessageId,
      proposal ? JSON.stringify(proposal) : null, proposal ? 'proposed' : null,
      choices ? JSON.stringify(choices) : null],
  );
  return shape(rows[0]);
}

/**
 * The owner pressed one of a question's buttons (migration 0123). Only the
 * first press counts. @returns {Promise<object|null>} the question row, null when already chosen
 */
async function choose(id, n) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_messages SET chosen = $2
      WHERE id = $1 AND role = 'assistant' AND choices IS NOT NULL AND chosen IS NULL
        AND $2 < jsonb_array_length(choices)
      RETURNING *`,
    [id, Number(n)],
  );
  return shape(rows[0]);
}

/**
 * An answer given without the worker: it is off or a message was stuck (the
 * owner's message `failed`), or the hub carried it out itself, like /learn
 * (`answered`).
 */
async function answerDirectly(ownerMessageId, text, ownerStatus = 'failed') {
  const { rows: owner } = await query(
    `UPDATE recruiter_assistant_messages SET status = $2
      WHERE id = $1 AND role = 'owner' AND status IN ('pending', 'working')
      RETURNING *`,
    [ownerMessageId, ownerStatus === 'answered' ? 'answered' : 'failed'],
  );
  if (!owner[0]) return null;
  const { rows } = await query(
    `INSERT INTO recruiter_assistant_messages (channel, role, text, reply_to)
     VALUES ($1, 'assistant', $2, $3) RETURNING *`,
    [owner[0].channel, String(text).slice(0, 8000), ownerMessageId],
  );
  return shape(rows[0]);
}

/** Owner messages a stopped worker never answered. */
async function stuck(minutes = 10) {
  const { rows } = await query(
    `SELECT * FROM recruiter_assistant_messages
      WHERE role = 'owner' AND status IN ('pending', 'working') AND created_at < NOW() - make_interval(mins => $1)
      ORDER BY created_at`,
    [minutes],
  );
  return rows.map(shape);
}

/** A proposal the assistant makes without being asked (the weekly digest, migration 0127), in the bot. */
async function proposeUnasked(text, proposal) {
  const { rows } = await query(
    `INSERT INTO recruiter_assistant_messages (channel, role, text, proposal, proposal_status)
     VALUES ('bot', 'assistant', $1, $2::jsonb, 'proposed') RETURNING *`,
    [String(text).slice(0, 8000), JSON.stringify(proposal)],
  );
  return shape(rows[0]);
}

async function setBotMessageId(id, botMessageId) {
  await query('UPDATE recruiter_assistant_messages SET bot_message_id = $2 WHERE id = $1', [id, botMessageId]);
}

async function getMessage(id) {
  const { rows } = await query('SELECT * FROM recruiter_assistant_messages WHERE id = $1', [id]);
  return shape(rows[0]);
}

/** The last `limit` messages, oldest first. */
async function recent(limit = 50) {
  const { rows } = await query(
    `SELECT * FROM (
       SELECT * FROM recruiter_assistant_messages ORDER BY created_at DESC, id DESC LIMIT $1
     ) m ORDER BY created_at, id`,
    [Math.max(1, Math.min(200, Number(limit) || 50))],
  );
  return rows.map(shape);
}

/**
 * The owner's answer to a proposal. A proposal older than a day expires
 * instead: settings move on, and a day-old change may no longer be meant.
 * @returns {Promise<object|null>} the row after the move, null when it had already moved
 */
async function decideProposal(id, approve) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_messages
        SET proposal_status = CASE WHEN created_at < NOW() - INTERVAL '1 day' THEN 'expired'
                                   WHEN $2 THEN 'applied' ELSE 'rejected' END,
            decided_at = NOW()
      WHERE id = $1 AND role = 'assistant' AND proposal_status = 'proposed'
      RETURNING *`,
    [id, Boolean(approve)],
  );
  return shape(rows[0]);
}

/** A proposal that could not be applied goes back to the owner as rejected, with why. */
async function markProposalFailed(id) {
  await query(
    "UPDATE recruiter_assistant_messages SET proposal_status = 'rejected' WHERE id = $1 AND proposal_status = 'applied'",
    [id],
  );
}

module.exports = {
  proposeUnasked,
  addOwnerMessage,
  claimPending,
  answer,
  choose,
  answerDirectly,
  stuck,
  setBotMessageId,
  getMessage,
  recent,
  decideProposal,
  markProposalFailed,
};
