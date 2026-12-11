'use strict';

/**
 * Recruiter Assistant: the day so far, for the owner's "today's report" in the chat with the
 * assistant (recruiter-assistant/lookup.py, 11 December 2026). Read only, from the events table:
 * what was sent, what waits for ✅, the "Needs you" notices, the HIRING posts and Safety's answers
 * passed on. Today runs from midnight in the settings' zone. Reasons are already scrubbed when
 * recorded; the worker scrubs its answer again.
 */

const { query } = require('../pool');

const TODAY = "(date_trunc('day', NOW() AT TIME ZONE $1) AT TIME ZONE $1)";
const LIST = 15;

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** @returns {Promise<object>} the day's counts and short lists, newest first */
async function today(timezone) {
  const [day, sent, waiting, waitingCount, needs, relays] = await Promise.all([
    query("SELECT to_char(NOW() AT TIME ZONE $1, 'YYYY-MM-DD') AS day", [timezone]),
    query(
      `SELECT chat_title, action, (draft ? 'hiring') AS hiring FROM recruiter_assistant_events
        WHERE status = 'sent' AND sent_at >= ${TODAY} ORDER BY sent_at DESC LIMIT 500`,
      [timezone],
    ),
    query(
      `SELECT id, chat_title, created_at, draft FROM recruiter_assistant_events
        WHERE status = 'awaiting' ORDER BY created_at DESC LIMIT ${LIST}`,
    ),
    query("SELECT COUNT(*)::int AS n FROM recruiter_assistant_events WHERE status = 'awaiting'"),
    query(
      `SELECT chat_title, created_at, reason FROM recruiter_assistant_events
        WHERE action = 'ask_owner' AND owner_notified_at >= ${TODAY} ORDER BY created_at DESC LIMIT ${LIST}`,
      [timezone],
    ),
    query(
      `SELECT chat_title, draft->>'relay' AS relay, status FROM recruiter_assistant_events
        WHERE draft ? 'relay' AND created_at >= ${TODAY} ORDER BY created_at DESC LIMIT ${LIST}`,
      [timezone],
    ),
  ]);
  const sentRows = sent.rows;
  const chats = [...new Set(sentRows.filter((r) => !r.hiring).map((r) => clip(r.chat_title, 60)).filter(Boolean))];
  return {
    day: day.rows[0]?.day || null,
    timezone,
    sentCount: sentRows.filter((r) => !r.hiring).length,
    sentChats: chats.slice(0, LIST),
    hiringPosts: sentRows.filter((r) => r.hiring).length,
    waitingCount: waitingCount.rows[0]?.n || 0,
    waiting: waiting.rows.map((r) => ({
      id: String(r.id),
      chat: clip(r.chat_title, 60),
      since: r.created_at,
      words: clip((r.draft?.messages || []).join(' / '), 160),
    })),
    needsYou: needs.rows.map((r) => ({ chat: clip(r.chat_title, 60), at: r.created_at, reason: clip(r.reason, 200) })),
    safetyRelays: relays.rows.map((r) => ({ chat: clip(r.chat_title, 60), relay: r.relay, status: r.status })),
  };
}

module.exports = { today };
