-- Migration 0128: recruiter assistant — a paid replay of past decisions, run once inside the worker
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, 11 December 2026, with a $3 cap): a super
-- admin queues a list of past cases (an event by its notice, the drafts of a
-- certainty band, a Safety answer in HIRING); the worker, which holds the
-- model key and reads Telegram, decides each one again with today's code
-- without recording or sending anything, and stops at the cap. `results` is a
-- pass/fail table: no message text, nothing personal.

CREATE TABLE IF NOT EXISTS recruiter_assistant_replays (
  id           BIGSERIAL PRIMARY KEY,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by   BIGINT,
  status       TEXT NOT NULL DEFAULT 'queued',
  cap_usd      NUMERIC(6, 2) NOT NULL,
  cases        JSONB NOT NULL,
  results      JSONB,
  cost_usd     NUMERIC(10, 4) NOT NULL DEFAULT 0,
  error        TEXT,
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ,
  CONSTRAINT recruiter_assistant_replays_status CHECK (status IN ('queued', 'running', 'done', 'failed')),
  CONSTRAINT recruiter_assistant_replays_cap CHECK (cap_usd > 0 AND cap_usd <= 3)
);
