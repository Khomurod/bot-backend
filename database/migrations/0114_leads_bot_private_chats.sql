-- Migration 0114: leads bot private chats
-- migrate:kind: schema
--
-- THE LEADS BOT ALSO WORKS IN EACH RECRUITER'S PRIVATE CHAT (owner, 2
-- December 2026). Until now everything — new leads, the auto-SMS, a
-- candidate's texts, the replies — went to the one leads group. The group
-- keeps all of it; a recruiter whose Telegram is linked now also gets their
-- own leads and their own number's texts privately, and can reply there: the
-- reply goes out as SMS from their number exactly as a reply in the group
-- does, and a copy is posted in the group.
--
--   leads_bot_starts          who pressed /start in the leads bot, so an
--                             administrator links a person they can SEE, never
--                             a typed id. A bot can only write to someone who
--                             has started it.
--   recruiters.telegram_user_id  the linked person; one Telegram account per
--                             recruiter, one recruiter per account
--   recruiter_dm_messages     a private copy of a group message, pointing at
--                             the group message's mirror row. A copy is NOT a
--                             second mirror row: the conversation's record (and
--                             what the after-hours reply reads) stays one row
--                             per SMS, and a reply to the copy finds the row
--                             through this link.
--
-- Additive and idempotent.

CREATE TABLE IF NOT EXISTS leads_bot_starts (
  telegram_user_id  BIGINT PRIMARY KEY,
  first_name        TEXT,
  last_name         TEXT,
  username          TEXT,
  started_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE recruiters ADD COLUMN IF NOT EXISTS telegram_user_id BIGINT;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_recruiters_telegram_user
  ON recruiters (telegram_user_id) WHERE telegram_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS recruiter_dm_messages (
  telegram_chat_id     BIGINT NOT NULL,
  telegram_message_id  BIGINT NOT NULL,
  mirror_id            INTEGER NOT NULL REFERENCES facebook_lead_sms_mirrors(id) ON DELETE CASCADE,
  recruiter_id         INTEGER NOT NULL REFERENCES recruiters(id) ON DELETE CASCADE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (telegram_chat_id, telegram_message_id)
);

CREATE INDEX IF NOT EXISTS idx_recruiter_dm_messages_mirror
  ON recruiter_dm_messages (mirror_id);

COMMENT ON TABLE recruiter_dm_messages IS
  'A copy, in a recruiter''s private chat with the leads bot, of a group message: a reply to it is a reply to that mirror row.';
