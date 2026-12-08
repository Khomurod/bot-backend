-- Migration 0121: recruiter assistant full auto — how sure it must be to send by itself
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 8 December 2026): "full auto, and when it is
-- not sure (below 85%), it asks me with ✅". In mode 'auto' (already allowed by
-- recruiter_assistant_settings_mode since 0115) a decision the model is at
-- least `auto_min_confidence` percent sure of is sent without the owner's ✅;
-- anything less, anything the guards held and every question to the owner
-- waits for ✅ exactly as in "Ask me first". The worker already turns anything
-- under 70% into a question to the owner, so the floor here is 70.
-- docs/architecture/recruiter-assistant.md → Stage 4.

ALTER TABLE recruiter_assistant_settings ADD COLUMN IF NOT EXISTS auto_min_confidence INTEGER NOT NULL DEFAULT 85;

ALTER TABLE recruiter_assistant_settings DROP CONSTRAINT IF EXISTS recruiter_assistant_settings_auto_min_confidence;
ALTER TABLE recruiter_assistant_settings ADD CONSTRAINT recruiter_assistant_settings_auto_min_confidence
  CHECK (auto_min_confidence BETWEEN 70 AND 100);

-- A decision sent without the owner's ✅ says so for good (the notice, the page),
-- whatever the setting says later.
ALTER TABLE recruiter_assistant_events ADD COLUMN IF NOT EXISTS auto_approved BOOLEAN NOT NULL DEFAULT FALSE;
