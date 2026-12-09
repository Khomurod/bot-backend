-- Migration 0126: recruiter assistant — a draft waiting for the owner's ✅ is reminded once
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 9 December 2026): drafts that waited for ✅
-- expired after two hours ("Too late") and the recruiter got no answer. After
-- 15 minutes without an answer the owner is reminded once, as a reply to the
-- draft's notice; `reminded_at` is when, so it happens once. (At 30 minutes, in
-- mode Auto, a reply in a chat becomes a holding "checking": a new row, made
-- once by its event_key, so it needs no column.)

ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;
