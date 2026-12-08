-- Migration 0117: recruiter assistant folders — the chats come from the owner's Telegram folders
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026): typing chat ids into the admin
-- is not how the owner works. The owner keeps chats in Telegram folders, so the
-- assistant now reads them from there: one folder of recruiter groups to scan
-- for driver offers (`scan_folder_id`, new), one folder of recruiters to talk
-- with (`watch_folder_id`, since 0115). A new group or recruiter is added by
-- putting the chat in the folder in Telegram; nothing changes here.
--
-- `telegram_info` is what the worker last saw of the owner's Telegram: who is
-- logged in and the folders (id, title, how many groups and people), so the
-- settings page can offer folders by NAME. It holds no message and no
-- credential. Refreshed when the login is saved, on "Refresh", and by the
-- running worker every ten minutes.

ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS scan_folder_id INTEGER;
ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS telegram_info JSONB;
ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS telegram_info_at TIMESTAMPTZ;

ALTER TABLE recruiter_assistant_settings DROP CONSTRAINT IF EXISTS recruiter_assistant_settings_scan_folder;
ALTER TABLE recruiter_assistant_settings ADD CONSTRAINT recruiter_assistant_settings_scan_folder
  CHECK (scan_folder_id IS NULL OR scan_folder_id > 0);
