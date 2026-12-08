-- Migration 0118: recruiter assistant messages — the owner talks to the assistant in plain words
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026): "a box where I can write my
-- commands, like the one I have with Claude". The owner writes on the settings
-- page or to the Wenze bot in a private chat; the assistant answers, and when
-- the owner asks for a change (hours, limits, folders, a new standing order in
-- the rules), it PROPOSES the change, which is applied only after the owner's
-- ✅. docs/architecture/recruiter-assistant.md → Talking to the assistant.
--
-- One row per message, either way:
--   role 'owner'     — what the owner wrote; status pending → working → answered | failed
--   role 'assistant' — the answer; `proposal` holds the change it offers, and
--                      `proposal_status` moves proposed → applied | rejected |
--                      expired by conditional UPDATEs (a double press applies once)
-- Kept 90 days (services/operations/dataRetention.js).

CREATE TABLE IF NOT EXISTS recruiter_assistant_messages (
  id               BIGSERIAL PRIMARY KEY,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  channel          TEXT NOT NULL,
  role             TEXT NOT NULL,
  text             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'answered',
  reply_to         BIGINT REFERENCES recruiter_assistant_messages(id) ON DELETE SET NULL,
  proposal         JSONB,
  proposal_status  TEXT,
  decided_at       TIMESTAMPTZ,
  -- The Telegram message it was shown in (channel 'bot'), so a button press can be matched to it.
  bot_message_id   BIGINT,
  CONSTRAINT recruiter_assistant_messages_channel CHECK (channel IN ('page', 'bot')),
  CONSTRAINT recruiter_assistant_messages_role CHECK (role IN ('owner', 'assistant')),
  CONSTRAINT recruiter_assistant_messages_status CHECK (status IN ('pending', 'working', 'answered', 'failed')),
  CONSTRAINT recruiter_assistant_messages_proposal CHECK (
    (proposal IS NULL AND proposal_status IS NULL)
    OR (proposal IS NOT NULL AND proposal_status IN ('proposed', 'applied', 'rejected', 'expired'))
  ),
  CONSTRAINT recruiter_assistant_messages_text_size CHECK (char_length(text) <= 8000)
);

CREATE INDEX IF NOT EXISTS recruiter_assistant_messages_created
  ON recruiter_assistant_messages (created_at DESC);
CREATE INDEX IF NOT EXISTS recruiter_assistant_messages_pending
  ON recruiter_assistant_messages (created_at)
  WHERE status IN ('pending', 'working');
