-- Migration 0122: recruiter assistant model cascade — the trial switch
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026: "so that we simply do not
-- waste tokens"). The model setting may now be 'cascade' (no column change:
-- `model` is free text checked by lib/recruiterAssistant/settingsRules.js):
-- Haiku first, then Sonnet, then Opus, stopping at the first answer sure
-- enough. Before switching it on, `cascade_trial` asks Haiku alongside the
-- chosen model on every decision and only RECORDS what it would have done
-- (recruiter_assistant_events.draft->'trial'), so the owner sees real numbers:
-- how often Haiku alone would have been enough, whether it agreed, and the
-- estimated cost. Off by default; it costs a little (Haiku calls).
-- docs/architecture/recruiter-assistant.md → Model cascade.

ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS cascade_trial BOOLEAN NOT NULL DEFAULT FALSE;
