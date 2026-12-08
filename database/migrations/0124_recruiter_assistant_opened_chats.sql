-- Migration 0124: recruiter assistant — the chats it opened itself are read like the folder
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026): the assistant wrote to the
-- authors of driver offers it found in the groups ("Hello", the post, "still
-- available?"), and then never read their replies: those private chats were
-- not in the owner's "3rd parties" folder. Every chat it opens is kept here
-- when the opening message is sent, and the worker reads these chats like the
-- folder for 30 days after the last opening. The owner's Telegram folders are
-- never edited. docs/architecture/recruiter-assistant.md → Chats it opened.
--
-- The authors of openings already sent are added once from the decisions.

CREATE TABLE IF NOT EXISTS recruiter_assistant_opened_chats (
  chat_id          BIGINT PRIMARY KEY,
  first_opened_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_opened_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  event_id         BIGINT,
  CONSTRAINT recruiter_assistant_opened_chats_person CHECK (chat_id > 0)
);

INSERT INTO recruiter_assistant_opened_chats (chat_id, first_opened_at, last_opened_at, event_id)
SELECT (draft->>'author_id')::bigint, MIN(sent_at), MAX(sent_at), MAX(id)
  FROM recruiter_assistant_events
 WHERE status = 'sent' AND sent_at IS NOT NULL
   AND draft->>'message_id' IS NOT NULL
   AND draft->>'author_id' ~ '^[1-9][0-9]{0,18}$'
 GROUP BY 1
ON CONFLICT (chat_id) DO NOTHING;
