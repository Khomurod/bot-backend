-- Migration 0125: Samsara safety events on the Gross Grand Prix screens
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- The owner, 9 December 2026: when Samsara catches a safety event, both
-- office race screens (/dispatch, /dispatchteam) leave the board, a map flies
-- to the place, and the road-camera clip plays beside the driver, the truck,
-- the place and what happened, then the board comes back.
-- docs/architecture/gross-race-safety-events.md.
--
-- ONE ROW (id = 1), written by Settings → Gross Grand Prix:
--
-- * enabled — the whole feature. On by default, and still nothing reaches a
--   screen until a screen link exists: the boards are PUBLIC pages, and a
--   driver's video, name and position go only to a screen opened with the
--   secret link below.
-- * hidden_behaviors — Samsara's behaviour labels NOT shown on the screens.
--   A list of what to HIDE, so a label Samsara adds later shows by default.
--   Unsafe parking is hidden from the start (the owner's choice): it is
--   nearly always at night and its clip is a parked truck.
-- * screen_key_hash — sha256 of the screen link's key, what every request
--   is checked against. screen_key_encrypted — the same key, encrypted only
--   under INTEGRATION_SECRET_KEY (never its DATABASE_URL fallback), so the
--   settings page can show the link again to a full administrator.
--   screen_key_fingerprint says which key material wrote it.
CREATE TABLE IF NOT EXISTS gross_race_safety_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  hidden_behaviors TEXT[] NOT NULL DEFAULT ARRAY['unsafeParking']::TEXT[],
  screen_key_hash TEXT NULL,
  screen_key_encrypted TEXT NULL,
  screen_key_fingerprint TEXT NULL,
  screen_key_created_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT NULL
);

INSERT INTO gross_race_safety_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- The screens ask "what happened in the last half hour" every 30 seconds
-- while one is open; the table had no index on the time alone.
CREATE INDEX IF NOT EXISTS idx_driver_safety_events_occurred
  ON driver_safety_events (occurred_at DESC);
