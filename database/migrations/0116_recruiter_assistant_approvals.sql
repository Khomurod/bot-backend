-- Migration 0116: recruiter assistant approvals — "Ask me first": a draft is sent only on the owner's ✅
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026: "Ask me first" between Shadow
-- and Auto). In mode 'ask' each draft that would send something goes to the
-- owner with ✅ Send / ✖ Skip, and the worker sends exactly that draft only
-- after ✅. docs/architecture/recruiter-assistant.md → Stage 3.
--
-- A DECISION'S LIFE, one column, every move a conditional UPDATE so a double
-- press or a retried request can never send twice:
--   recorded  — shadow, or nothing to send (never sent)
--   awaiting  — shown to the owner with the buttons
--   approved  — ✅ pressed; waiting for the worker
--   sending   — claimed by the worker (one claim per row)
--   sent / failed — what Telegram answered
--   rejected  — ✖ pressed
--   expired   — nobody pressed in time, or pressed too late
--   stale     — the chat moved on before it was sent (the owner answered, or
--               the recruiter wrote again), so it was not sent
-- Rows recorded before this migration are 'recorded'.

ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'recorded';
ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS owner_chat_id BIGINT;
ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS owner_message_id BIGINT;
ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ;
ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS send_error TEXT;

ALTER TABLE recruiter_assistant_events DROP CONSTRAINT IF EXISTS recruiter_assistant_events_status;
ALTER TABLE recruiter_assistant_events ADD CONSTRAINT recruiter_assistant_events_status CHECK (
  status IN ('recorded', 'awaiting', 'approved', 'sending', 'sent', 'failed', 'rejected', 'expired', 'stale')
);

-- The worker asks for approved rows every few seconds; only a handful ever
-- match, so the index holds only the rows still in flight.
CREATE INDEX IF NOT EXISTS recruiter_assistant_events_in_flight
  ON recruiter_assistant_events (created_at)
  WHERE status IN ('awaiting', 'approved', 'sending');

-- Sends per hour are capped (owner's setting); counted from this.
CREATE INDEX IF NOT EXISTS recruiter_assistant_events_sent
  ON recruiter_assistant_events (sent_at)
  WHERE status = 'sent';

-- How many messages it may send in an hour, and how long a draft waits for ✅.
ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS hourly_send_cap INTEGER NOT NULL DEFAULT 20;
ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS approval_minutes INTEGER NOT NULL DEFAULT 120;
ALTER TABLE recruiter_assistant_settings DROP CONSTRAINT IF EXISTS recruiter_assistant_settings_send_cap;
ALTER TABLE recruiter_assistant_settings ADD CONSTRAINT recruiter_assistant_settings_send_cap
  CHECK (hourly_send_cap BETWEEN 1 AND 60);
ALTER TABLE recruiter_assistant_settings DROP CONSTRAINT IF EXISTS recruiter_assistant_settings_approval_minutes;
ALTER TABLE recruiter_assistant_settings ADD CONSTRAINT recruiter_assistant_settings_approval_minutes
  CHECK (approval_minutes BETWEEN 10 AND 1440);
