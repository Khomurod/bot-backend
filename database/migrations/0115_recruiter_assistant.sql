-- Migration 0115: recruiter assistant — the owner's Telegram account, talking to recruiters
-- migrate:kind: schema
--
-- Keep it additive and idempotent (IF NOT EXISTS / ON CONFLICT). Review the
-- full diff before pushing — this repo can auto-deploy. See
-- database/migrations/README.md.
--
-- WHAT THIS IS FOR (the owner, December 2026). Third-party recruiters offer
-- company drivers in Telegram groups and in private chats with the owner's OWN
-- account. A worker (recruiter-assistant/, Python, a child of index.js) logs in
-- as that account, reads those chats and decides what to answer.
-- docs/architecture/recruiter-assistant.md.
--
-- OFF BY DEFAULT. `mode` starts 'off', and the CHECKs below refuse any other
-- mode until (1) the owner who receives the drafts is saved AND a test message
-- reached them, and (2) all four credentials are stored. In stage 1 the
-- settings rules (lib/recruiterAssistant/settingsRules.js) accept only 'off'
-- and 'shadow'; 'ask' and 'auto' are listed here so the stage that builds them
-- needs no migration.
--
-- NO BUSINESS DATA IN THIS FILE. The repository is public: the groups to read,
-- the folder, the hiring rules and the owner's style are entered on
-- Settings → Recruiter Assistant, never seeded here.
--
-- CREDENTIALS are ciphertext from lib/security/sharedIntegrationCrypto.js,
-- written only under INTEGRATION_SECRET_KEY (docs/architecture/app-secrets.md);
-- `credentials_fingerprint` records which key wrote them. No value is ever
-- returned by the API, logged or audited.

CREATE TABLE IF NOT EXISTS recruiter_assistant_settings (
  id                       SMALLINT PRIMARY KEY DEFAULT 1,
  mode                     TEXT NOT NULL DEFAULT 'off',
  -- Pause keeps the mode, so Resume returns to it.
  paused                   BOOLEAN NOT NULL DEFAULT FALSE,
  timezone                 TEXT NOT NULL DEFAULT 'America/Chicago',
  -- {"mon": {"from": "06:00", "to": "21:00"} | null, ... "sun": ...}; null = not that day.
  schedule                 JSONB NOT NULL DEFAULT '{
    "mon": {"from": "06:00", "to": "21:00"}, "tue": {"from": "06:00", "to": "21:00"},
    "wed": {"from": "06:00", "to": "21:00"}, "thu": {"from": "06:00", "to": "21:00"},
    "fri": {"from": "06:00", "to": "21:00"}, "sat": {"from": "06:00", "to": "21:00"},
    "sun": {"from": "06:00", "to": "21:00"}
  }'::jsonb,
  model                    TEXT NOT NULL DEFAULT 'claude-sonnet-5-5',
  daily_budget_usd         NUMERIC(8, 2) NOT NULL DEFAULT 5,
  scan_interval_minutes    INTEGER NOT NULL DEFAULT 30,
  -- Groups read on the timer, and chats read the moment a message arrives.
  scan_chat_ids            BIGINT[] NOT NULL DEFAULT '{}',
  watch_folder_id          INTEGER,
  watch_chat_ids           BIGINT[] NOT NULL DEFAULT '{}',
  -- The owner's hiring rules, style and company block, as he writes them.
  rules_text               TEXT NOT NULL DEFAULT '',
  -- The hard limits the code enforces whatever the rules text says.
  max_cpm                  INTEGER NOT NULL DEFAULT 85,
  -- Percentage of gross a driver may ask (0 = CPM only).
  max_percent_pay          INTEGER NOT NULL DEFAULT 30,
  min_experience_years     NUMERIC(4, 1) NOT NULL DEFAULT 2,
  max_driver_age           INTEGER NOT NULL DEFAULT 60,
  -- The highest recruiter's fee, in dollars, it may agree to without asking
  -- (0 = never: a fee is only ever answered "checking").
  max_fee_usd              INTEGER NOT NULL DEFAULT 0,
  -- The one person drafts go to and the only one obeyed: a Telegram USER id.
  owner_telegram_id        BIGINT,
  owner_verified_at        TIMESTAMPTZ,
  notify_drafts            BOOLEAN NOT NULL DEFAULT TRUE,
  tg_api_id_encrypted      TEXT,
  tg_api_hash_encrypted    TEXT,
  tg_session_encrypted     TEXT,
  anthropic_key_encrypted  TEXT,
  anthropic_key_last4      TEXT,
  credentials_fingerprint  TEXT,
  credentials_updated_at   TIMESTAMPTZ,
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by               INTEGER,
  CONSTRAINT recruiter_assistant_settings_singleton CHECK (id = 1),
  CONSTRAINT recruiter_assistant_settings_mode CHECK (mode IN ('off', 'shadow', 'ask', 'auto')),
  CONSTRAINT recruiter_assistant_settings_budget CHECK (daily_budget_usd BETWEEN 1 AND 100),
  CONSTRAINT recruiter_assistant_settings_interval CHECK (scan_interval_minutes BETWEEN 5 AND 240),
  CONSTRAINT recruiter_assistant_settings_max_cpm CHECK (max_cpm BETWEEN 40 AND 150),
  CONSTRAINT recruiter_assistant_settings_min_years CHECK (min_experience_years BETWEEN 0 AND 10),
  CONSTRAINT recruiter_assistant_settings_max_age CHECK (max_driver_age BETWEEN 40 AND 90),
  CONSTRAINT recruiter_assistant_settings_max_percent CHECK (max_percent_pay BETWEEN 0 AND 50),
  CONSTRAINT recruiter_assistant_settings_max_fee CHECK (max_fee_usd BETWEEN 0 AND 5000),
  CONSTRAINT recruiter_assistant_settings_owner CHECK (owner_telegram_id IS NULL OR owner_telegram_id > 0),
  CONSTRAINT recruiter_assistant_settings_folder CHECK (watch_folder_id IS NULL OR watch_folder_id > 0),
  CONSTRAINT recruiter_assistant_settings_rules_size CHECK (char_length(rules_text) <= 40000),
  CONSTRAINT recruiter_assistant_settings_on_needs_owner CHECK (
    mode = 'off' OR (owner_telegram_id IS NOT NULL AND owner_verified_at IS NOT NULL)
  ),
  CONSTRAINT recruiter_assistant_settings_on_needs_credentials CHECK (
    mode = 'off' OR (
      tg_api_id_encrypted IS NOT NULL AND tg_api_hash_encrypted IS NOT NULL
      AND tg_session_encrypted IS NOT NULL AND anthropic_key_encrypted IS NOT NULL
    )
  )
);

INSERT INTO recruiter_assistant_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- One row per decision (or a skip worth knowing about). `event_key` is made by
-- the worker for each decision, so a request it retries after a network blip
-- is recorded — and told to the owner — once. Kept 90 days
-- (services/operations/dataRetention.js).
CREATE TABLE IF NOT EXISTS recruiter_assistant_events (
  id                  BIGSERIAL PRIMARY KEY,
  event_key           TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  mode                TEXT NOT NULL,
  -- 'chat' (a message arrived), 'scan' (a group on the timer),
  -- 'catch_up' (handled when the schedule opened), 'system' (budget, login).
  source              TEXT NOT NULL,
  chat_id             BIGINT,
  chat_title          TEXT,
  message_ids         BIGINT[] NOT NULL DEFAULT '{}',
  outcome             TEXT NOT NULL,
  action              TEXT,
  -- {"messages": ["...", ...]} — what it would send (stage 1: never sent).
  draft               JSONB,
  reason              TEXT,
  model               TEXT,
  input_tokens        INTEGER NOT NULL DEFAULT 0,
  output_tokens       INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens   INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd            NUMERIC(10, 5) NOT NULL DEFAULT 0,
  owner_notified_at   TIMESTAMPTZ,
  CONSTRAINT recruiter_assistant_events_key UNIQUE (event_key),
  CONSTRAINT recruiter_assistant_events_mode CHECK (mode IN ('off', 'shadow', 'ask', 'auto')),
  CONSTRAINT recruiter_assistant_events_source CHECK (source IN ('chat', 'scan', 'catch_up', 'system')),
  CONSTRAINT recruiter_assistant_events_outcome CHECK (
    outcome IN ('decided', 'filtered', 'budget_reached', 'error')
  ),
  CONSTRAINT recruiter_assistant_events_action CHECK (
    action IS NULL OR action IN ('reply', 'post_hiring', 'ask_owner', 'silent')
  ),
  CONSTRAINT recruiter_assistant_events_cost CHECK (cost_usd >= 0)
);

CREATE INDEX IF NOT EXISTS recruiter_assistant_events_created
  ON recruiter_assistant_events (created_at DESC);

-- The newest message handled per chat. Only ever moves forward; a chat seen for
-- the first time starts at its newest message, so history is never answered.
CREATE TABLE IF NOT EXISTS recruiter_assistant_cursors (
  chat_id          BIGINT PRIMARY KEY,
  last_message_id  BIGINT NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT recruiter_assistant_cursors_message CHECK (last_message_id >= 0)
);
