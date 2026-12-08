-- Migration 0119: recruiter assistant contacts — who else the assistant may write to
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026: "after Safety approves a
-- driver, send the driver's card from my account to the dispatch manager; I
-- give his Telegram id"). Besides answering in the chat it reads, a decision
-- may now send to another chat or forward messages there — but only to the
-- chats of the owner's two folders and the people and groups named here
-- (`[{"name": "Dispatch John", "chatId": "123456789"}]`). Anyone else is refused
-- in code, before and again right at sending. Edited on the settings page or
-- by the owner's ✅ on a chat proposal. No business data is seeded.

ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS contacts JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE recruiter_assistant_settings DROP CONSTRAINT IF EXISTS recruiter_assistant_settings_contacts;
ALTER TABLE recruiter_assistant_settings ADD CONSTRAINT recruiter_assistant_settings_contacts
  CHECK (jsonb_typeof(contacts) = 'array' AND jsonb_array_length(contacts) <= 30);
