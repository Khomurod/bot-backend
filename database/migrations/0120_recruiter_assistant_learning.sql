-- Migration 0120: recruiter assistant learning — the owner's lessons, and the owner's own past answers
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026): "the agent must learn from my
-- past chats, and I write /learn before or after a text and it learns that, or
-- stops making the mistake I noticed". docs/architecture/recruiter-assistant.md
-- → Learning.
--
-- recruiter_assistant_lessons: what the owner taught with /learn, in the
-- owner's own words (never rewritten), with the draft it was about when it was a
-- reply to one. Every decision's prompt carries the active lessons. Kept until
-- the owner removes one.
--
-- recruiter_assistant_examples: pairs "a recruiter wrote → the owner answered",
-- read by the worker from the owner's own Telegram chats (the last 90 days, then
-- every day). The most similar ones are shown to the model next to each new
-- message. One row per answer message (UNIQUE), so reading a chat again adds
-- nothing twice. Messages the assistant itself sent are never learned from.
-- Kept a year (services/operations/dataRetention.js).

CREATE TABLE IF NOT EXISTS recruiter_assistant_lessons (
  id          BIGSERIAL PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source      TEXT NOT NULL,
  text        TEXT NOT NULL,
  context     TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT recruiter_assistant_lessons_source CHECK (source IN ('page', 'bot')),
  CONSTRAINT recruiter_assistant_lessons_text CHECK (char_length(text) BETWEEN 1 AND 2000),
  CONSTRAINT recruiter_assistant_lessons_context CHECK (context IS NULL OR char_length(context) <= 1500)
);

CREATE TABLE IF NOT EXISTS recruiter_assistant_examples (
  id                BIGSERIAL PRIMARY KEY,
  chat_id           BIGINT NOT NULL,
  owner_message_id  BIGINT NOT NULL,
  said_at           TIMESTAMPTZ NOT NULL,
  recruiter_text    TEXT NOT NULL,
  owner_reply       TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT recruiter_assistant_examples_message UNIQUE (chat_id, owner_message_id),
  CONSTRAINT recruiter_assistant_examples_size CHECK (
    char_length(recruiter_text) <= 1000 AND char_length(owner_reply) <= 1000
  )
);

CREATE INDEX IF NOT EXISTS recruiter_assistant_examples_said ON recruiter_assistant_examples (said_at DESC);

-- What the assistant itself sent, so it is never learned from as the owner's own words.
ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS sent_message_ids JSONB;
