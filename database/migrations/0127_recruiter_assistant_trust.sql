-- Migration 0127: recruiter assistant — earned trust per reply type, the owner's corrections, the weekly digest
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 11 December 2026: "Yes, next batch"):
-- - recruiter_assistant_trust: for each simple reply type ("checking", "got
--   you", the price question...), how many of its drafts in a row the owner
--   approved with ✅. Five in a row and the type goes out by itself at a lower
--   certainty; a ✖, or the owner answering the chat differently, starts it
--   again at 0 (lib/recruiterAssistant/trust.js).
-- - recruiter_assistant_corrections: the app had a draft, the owner wrote
--   something else in that chat. {what they wrote, the app's draft, the owner's
--   answer} is kept and shown to the model in similar situations later.
-- - recruiter_assistant_digests: one weekly digest (patterns the owner showed
--   three or more times, proposed as rules with ✅) per week, made once.

CREATE TABLE IF NOT EXISTS recruiter_assistant_trust (
  reply_type   TEXT PRIMARY KEY,
  streak       INTEGER NOT NULL DEFAULT 0,
  approved     INTEGER NOT NULL DEFAULT 0,
  reset_reason TEXT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS recruiter_assistant_corrections (
  id               BIGSERIAL PRIMARY KEY,
  chat_id          BIGINT NOT NULL,
  owner_message_id BIGINT NOT NULL,
  event_id         BIGINT,
  reply_type       TEXT,
  said_at          TIMESTAMPTZ NOT NULL,
  situation        TEXT NOT NULL,
  app_draft        TEXT NOT NULL,
  owner_reply      TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT recruiter_assistant_corrections_once UNIQUE (chat_id, owner_message_id)
);
CREATE INDEX IF NOT EXISTS recruiter_assistant_corrections_said_at ON recruiter_assistant_corrections (said_at DESC);

CREATE TABLE IF NOT EXISTS recruiter_assistant_digests (
  week_start  DATE PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  patterns    INTEGER NOT NULL DEFAULT 0
);
