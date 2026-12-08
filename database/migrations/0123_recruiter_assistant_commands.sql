-- Migration 0123: recruiter assistant Telegram commands, phase 1 — the owner's HIRING post
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026): "it should do the Telegram
-- commands, like you do: take this CDL from this chat and send it to hiring;
-- very carefully". Phase 1: the owner's command, in the page chat or the
-- Wenze bot, becomes a HIRING post that is sent only after the owner's ✅ on
-- a preview. docs/architecture/recruiter-assistant.md → Telegram commands.
--
-- recruiter_assistant_settings.hiring_chat_id: where such a post goes (a test
-- group first, then HIRING); hiring_tag_text: the owner's reply under the post
-- (who checks the driver). No business data is seeded: both are set on the page.
--
-- recruiter_assistant_events.source 'command': a post the owner asked for. The
-- row is the audit: the command (draft.command), the post as previewed
-- (draft.hiring), who approved (the owner's press on the notice), what happened
-- (status, send_error). Never a picture: previews pass through memory only.
--
-- recruiter_assistant_messages.context: the assistant's message the owner was
-- answering in the bot; choices / chosen: the buttons of a question the
-- assistant asked back, and which one the owner pressed (once).

ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS hiring_chat_id BIGINT;
ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS hiring_tag_text TEXT NOT NULL DEFAULT '';

ALTER TABLE recruiter_assistant_settings DROP CONSTRAINT IF EXISTS recruiter_assistant_settings_hiring_chat;
ALTER TABLE recruiter_assistant_settings ADD CONSTRAINT recruiter_assistant_settings_hiring_chat
  CHECK (hiring_chat_id IS NULL OR hiring_chat_id <> 0);
ALTER TABLE recruiter_assistant_settings DROP CONSTRAINT IF EXISTS recruiter_assistant_settings_hiring_tag;
ALTER TABLE recruiter_assistant_settings ADD CONSTRAINT recruiter_assistant_settings_hiring_tag
  CHECK (char_length(hiring_tag_text) <= 300);

ALTER TABLE recruiter_assistant_events DROP CONSTRAINT IF EXISTS recruiter_assistant_events_source;
ALTER TABLE recruiter_assistant_events ADD CONSTRAINT recruiter_assistant_events_source
  CHECK (source IN ('chat', 'scan', 'catch_up', 'system', 'command'));

ALTER TABLE recruiter_assistant_messages ADD COLUMN IF NOT EXISTS context TEXT;
ALTER TABLE recruiter_assistant_messages ADD COLUMN IF NOT EXISTS choices JSONB;
ALTER TABLE recruiter_assistant_messages ADD COLUMN IF NOT EXISTS chosen INTEGER;

ALTER TABLE recruiter_assistant_messages DROP CONSTRAINT IF EXISTS recruiter_assistant_messages_context_size;
ALTER TABLE recruiter_assistant_messages ADD CONSTRAINT recruiter_assistant_messages_context_size
  CHECK (context IS NULL OR char_length(context) <= 1500);
ALTER TABLE recruiter_assistant_messages DROP CONSTRAINT IF EXISTS recruiter_assistant_messages_choices;
ALTER TABLE recruiter_assistant_messages ADD CONSTRAINT recruiter_assistant_messages_choices
  CHECK (choices IS NULL OR (jsonb_typeof(choices) = 'array' AND jsonb_array_length(choices) BETWEEN 2 AND 5));
ALTER TABLE recruiter_assistant_messages DROP CONSTRAINT IF EXISTS recruiter_assistant_messages_chosen;
ALTER TABLE recruiter_assistant_messages ADD CONSTRAINT recruiter_assistant_messages_chosen
  CHECK (chosen IS NULL OR (choices IS NOT NULL AND chosen BETWEEN 0 AND 4));
