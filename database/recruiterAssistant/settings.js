'use strict';

/**
 * Recruiter Assistant settings — single-row store (id = 1),
 * Settings → Recruiter Assistant. docs/architecture/recruiter-assistant.md.
 *
 * OFF BY DEFAULT. Leaving 'off' needs the owner reached by a test message, all
 * four credentials, the rules text and something to read — refused here in
 * words and again by the table's CHECKs. Changing the owner clears that proof
 * and switches the feature off. No environment variable can switch it on.
 *
 * CREDENTIALS ARE WRITE-ONLY. `getSettings()` says whether each is set (and the
 * Anthropic key's last four characters); only `getWorkerCredentials()` opens
 * them, for the worker's spawn environment, and nothing here logs a value.
 * They are encrypted ONLY under INTEGRATION_SECRET_KEY, never the
 * DATABASE_URL-derived fallback (docs/architecture/app-secrets.md rule 2).
 *
 * Only 42P01 (the table does not exist yet — a deploy before migration 0115)
 * reads as "switched off"; any other failure is thrown.
 */

const { query } = require('../pool');
const sharedCrypto = require('../../lib/security/sharedIntegrationCrypto');
const rules = require('../../lib/recruiterAssistant/settingsRules');

const CACHE_TTL_MS = 60 * 1000;
const UNDEFINED_TABLE = '42P01';

let cache = null;
let cacheExpiresAt = 0;
let generation = 0;

/** A user-input validation failure; the route maps this to HTTP 400. */
class RecruiterAssistantSettingsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RecruiterAssistantSettingsError';
    this.statusCode = 400;
  }
}

function invalidateCache() {
  cache = null;
  cacheExpiresAt = 0;
  generation += 1;
}

async function getRow() {
  try {
    const { rows } = await query('SELECT * FROM recruiter_assistant_settings WHERE id = 1');
    return rows[0] || null;
  } catch (err) {
    if (err && err.code === UNDEFINED_TABLE) return null;
    throw err;
  }
}

/** The environment holding ONLY the explicit key, so the fallback can never be used. */
function explicitKeyEnv(env = process.env) {
  const key = String(env.INTEGRATION_SECRET_KEY || '').trim();
  return key ? { INTEGRATION_SECRET_KEY: key } : null;
}

function canOpen(row, env = process.env) {
  const keyEnv = explicitKeyEnv(env);
  if (!keyEnv || !row?.credentials_fingerprint) return false;
  return row.credentials_fingerprint === sharedCrypto.fingerprint(keyEnv);
}

function credentialFlags(row, env = process.env) {
  const anyStored = Boolean(row && (row.tg_api_id_encrypted || row.tg_api_hash_encrypted
    || row.tg_session_encrypted || row.anthropic_key_encrypted));
  return {
    telegramApiId: Boolean(row?.tg_api_id_encrypted),
    telegramApiHash: Boolean(row?.tg_api_hash_encrypted),
    telegramSession: Boolean(row?.tg_session_encrypted),
    anthropicKey: Boolean(row?.anthropic_key_encrypted),
    anthropicKeyLast4: row?.anthropic_key_last4 || null,
    updatedAt: row?.credentials_updated_at || null,
    // Stored under another key (or this server has none): they cannot be opened here.
    unreadable: anyStored && !canOpen(row, env),
    canStore: Boolean(explicitKeyEnv(env)),
  };
}

function shape(row) {
  return {
    mode: row?.mode || 'off',
    paused: Boolean(row?.paused),
    timezone: row?.timezone || 'America/Chicago',
    schedule: row?.schedule || null,
    model: row?.model || rules.MODELS[0].id,
    dailyBudgetUsd: row ? Number(row.daily_budget_usd) : 5,
    scanIntervalMinutes: row?.scan_interval_minutes ?? 30,
    scanChatIds: (row?.scan_chat_ids || []).map(String),
    watchFolderId: row?.watch_folder_id ?? null,
    scanFolderId: row?.scan_folder_id ?? null,
    watchChatIds: (row?.watch_chat_ids || []).map(String),
    rulesText: row?.rules_text || '',
    maxCpm: row?.max_cpm ?? 85,
    minExperienceYears: row ? Number(row.min_experience_years) : 2,
    maxDriverAge: row?.max_driver_age ?? 60,
    maxPercentPay: row?.max_percent_pay ?? 30,
    maxFeeUsd: row?.max_fee_usd ?? 0,
    hourlySendCap: row?.hourly_send_cap ?? 20,
    approvalMinutes: row?.approval_minutes ?? 120,
    autoMinConfidence: row?.auto_min_confidence ?? 85,
    cascadeTrial: Boolean(row?.cascade_trial),
    hiringChatId: row?.hiring_chat_id ? String(row.hiring_chat_id) : null,
    hiringTagText: row?.hiring_tag_text || '',
    telegramInfo: row?.telegram_info || null,
    contacts: Array.isArray(row?.contacts) ? row.contacts : [],
    telegramInfoAt: row?.telegram_info_at || null,
    ownerTelegramId: row?.owner_telegram_id ? String(row.owner_telegram_id) : null,
    ownerVerifiedAt: row?.owner_verified_at || null,
    notifyDrafts: row ? Boolean(row.notify_drafts) : true,
    credentials: credentialFlags(row),
    updatedAt: row?.updated_at || null,
    updatedBy: row?.updated_by ?? null,
    tableMissing: !row,
  };
}

async function getSettings({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && cache && now < cacheExpiresAt) return cache;
  const startedAt = generation;
  const value = shape(await getRow());
  if (startedAt === generation) {
    cache = value;
    cacheExpiresAt = now + CACHE_TTL_MS;
  }
  return value;
}

/**
 * Save. Omitted fields keep their stored value. Credentials are not saved
 * here (`saveCredentials`).
 */
async function updateSettings(patch = {}, adminId = null) {
  const { values, error } = rules.validatePatch(patch);
  if (error) throw new RecruiterAssistantSettingsError(error);
  const row = await getRow();
  if (!row) throw new RecruiterAssistantSettingsError('The Recruiter Assistant tables are not created yet. Restart after the update.');
  const current = shape(row);
  const next = { ...current, ...values };
  const ownerChanged = values.ownerTelegramId !== undefined && values.ownerTelegramId !== current.ownerTelegramId;
  if (ownerChanged) {
    next.ownerVerifiedAt = null;
    // A new owner has not been reached yet, so the feature goes off with the change.
    next.mode = 'off';
  }
  if (next.mode !== 'off') {
    const missing = rules.missingToRun(next);
    if (missing.length) throw new RecruiterAssistantSettingsError(`Before switching on: ${missing.join(' ')}`);
  }

  const { rows } = await query(
    `UPDATE recruiter_assistant_settings
        SET mode = $1, paused = $2, timezone = $3, schedule = $4::jsonb, model = $5,
            daily_budget_usd = $6, scan_interval_minutes = $7, scan_chat_ids = $8::bigint[],
            watch_folder_id = $9, watch_chat_ids = $10::bigint[], rules_text = $11,
            max_cpm = $12, min_experience_years = $13, max_driver_age = $14,
            owner_telegram_id = $15::bigint, owner_verified_at = $16, notify_drafts = $17,
            max_percent_pay = $19, max_fee_usd = $20, hourly_send_cap = $21, approval_minutes = $22,
            scan_folder_id = $23, contacts = $24::jsonb, auto_min_confidence = $25, cascade_trial = $26,
            hiring_chat_id = $27::bigint, hiring_tag_text = $28,
            updated_at = NOW(), updated_by = $18
      WHERE id = 1
      RETURNING *`,
    [
      next.mode, next.paused, next.timezone, JSON.stringify(next.schedule), next.model,
      next.dailyBudgetUsd, next.scanIntervalMinutes, next.scanChatIds,
      next.watchFolderId, next.watchChatIds, next.rulesText,
      next.maxCpm, next.minExperienceYears, next.maxDriverAge,
      next.ownerTelegramId, next.ownerVerifiedAt, next.notifyDrafts, adminId,
      next.maxPercentPay, next.maxFeeUsd, next.hourlySendCap, next.approvalMinutes,
      next.scanFolderId, JSON.stringify(next.contacts || []), next.autoMinConfidence, next.cascadeTrial,
      next.hiringChatId, next.hiringTagText || '',
    ],
  );
  invalidateCache();
  return shape(rows[0] || null);
}

/**
 * What the worker saw of the owner's Telegram (who is logged in, the folders).
 * The logged-in account becomes the owner when none is saved yet; it still has
 * to be reached by the test message before anything runs.
 */
async function saveTelegramInfo(info) {
  const meId = info?.me?.id ? String(info.me.id) : null;
  const { rows } = await query(
    `UPDATE recruiter_assistant_settings
        SET telegram_info = $1::jsonb, telegram_info_at = NOW(),
            owner_telegram_id = COALESCE(owner_telegram_id, $2::bigint)
      WHERE id = 1
      RETURNING *`,
    [JSON.stringify(info), meId],
  );
  invalidateCache();
  return shape(rows[0] || null);
}

/** Pause or resume from the owner's Telegram button. Returns the new settings. */
async function setPaused(paused) {
  const { rows } = await query(
    'UPDATE recruiter_assistant_settings SET paused = $1, updated_at = NOW() WHERE id = 1 RETURNING *',
    [Boolean(paused)],
  );
  invalidateCache();
  return shape(rows[0] || null);
}

/**
 * A test message reached this owner. Recorded only while they are still the
 * saved owner — a proof for one person is no proof for another.
 */
async function markOwnerVerified(ownerTelegramId) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_settings
        SET owner_verified_at = NOW(), updated_at = NOW()
      WHERE id = 1 AND owner_telegram_id = $1::bigint
      RETURNING *`,
    [String(ownerTelegramId)],
  );
  invalidateCache();
  return rows[0] ? shape(rows[0]) : null;
}

const CREDENTIAL_CHECKS = {
  telegramApiId: [/^[1-9]\d{3,11}$/, 'The Telegram API ID is digits only (from my.telegram.org).'],
  telegramApiHash: [/^[0-9a-f]{32}$/i, 'The Telegram API hash is 32 letters and digits (from my.telegram.org).'],
  telegramSession: [/^[A-Za-z0-9_\-=+/]{100,2000}$/, 'The Telegram session must be the long text the login helper produced.'],
  anthropicKey: [/^sk-ant-[A-Za-z0-9_-]{20,300}$/, 'The Anthropic API key starts with "sk-ant-".'],
};
const CREDENTIAL_COLUMNS = {
  telegramApiId: 'tg_api_id_encrypted',
  telegramApiHash: 'tg_api_hash_encrypted',
  telegramSession: 'tg_session_encrypted',
  anthropicKey: 'anthropic_key_encrypted',
};

/**
 * Store any of the four credentials. A field left empty keeps the stored value.
 * Refused without INTEGRATION_SECRET_KEY, and refused when the stored ones were
 * written under another key and this save would leave a mix.
 *
 * @returns {Promise<object>} the shaped settings (flags only, never values)
 */
async function saveCredentials(input = {}, adminId = null, env = process.env) {
  const keyEnv = explicitKeyEnv(env);
  if (!keyEnv) {
    throw new RecruiterAssistantSettingsError(
      'This server has no INTEGRATION_SECRET_KEY, so nothing secret can be stored. Ask whoever runs the server.',
    );
  }
  const given = {};
  for (const [field, [pattern, message]] of Object.entries(CREDENTIAL_CHECKS)) {
    const value = String(input[field] ?? '').trim();
    if (!value) continue;
    if (!pattern.test(value)) throw new RecruiterAssistantSettingsError(message);
    given[field] = value;
  }
  if (!Object.keys(given).length) throw new RecruiterAssistantSettingsError('Nothing to save: every field was empty.');

  const row = await getRow();
  if (!row) throw new RecruiterAssistantSettingsError('The Recruiter Assistant tables are not created yet. Restart after the update.');
  const flags = credentialFlags(row, env);
  if (flags.unreadable && Object.keys(given).length < 4) {
    throw new RecruiterAssistantSettingsError(
      'The saved credentials were stored under another server key. Enter all four again.',
    );
  }
  const sets = [];
  const params = [];
  for (const [field, value] of Object.entries(given)) {
    params.push(sharedCrypto.encryptShared(value, keyEnv));
    sets.push(`${CREDENTIAL_COLUMNS[field]} = $${params.length}`);
  }
  if (given.anthropicKey) {
    params.push(given.anthropicKey.slice(-4));
    sets.push(`anthropic_key_last4 = $${params.length}`);
  }
  params.push(sharedCrypto.fingerprint(keyEnv));
  sets.push(`credentials_fingerprint = $${params.length}`);
  params.push(adminId);
  sets.push(`updated_by = $${params.length}`);
  const { rows } = await query(
    `UPDATE recruiter_assistant_settings
        SET ${sets.join(', ')}, credentials_updated_at = NOW(), updated_at = NOW()
      WHERE id = 1
      RETURNING *`,
    params,
  );
  invalidateCache();
  return shape(rows[0] || null);
}

/** Forget every credential; the feature goes off with them. */
async function clearCredentials(adminId = null) {
  const { rows } = await query(
    `UPDATE recruiter_assistant_settings
        SET mode = 'off', tg_api_id_encrypted = NULL, tg_api_hash_encrypted = NULL,
            tg_session_encrypted = NULL, anthropic_key_encrypted = NULL, anthropic_key_last4 = NULL,
            credentials_fingerprint = NULL, credentials_updated_at = NOW(),
            updated_at = NOW(), updated_by = $1
      WHERE id = 1
      RETURNING *`,
    [adminId],
  );
  invalidateCache();
  return shape(rows[0] || null);
}

/**
 * The opened credentials, for the worker's spawn environment ONLY. Null when
 * any is missing or cannot be opened with this server's key. Never log it.
 */
async function getWorkerCredentials(env = process.env) {
  const row = await getRow();
  const keyEnv = explicitKeyEnv(env);
  if (!row || !keyEnv || !canOpen(row, env)) return null;
  const out = {};
  for (const [field, column] of Object.entries(CREDENTIAL_COLUMNS)) {
    const value = sharedCrypto.safeDecryptShared(row[column], keyEnv);
    if (!value) return null;
    out[field] = value;
  }
  return out;
}

module.exports = {
  RecruiterAssistantSettingsError,
  CACHE_TTL_MS,
  invalidateCache,
  getSettings,
  updateSettings,
  setPaused,
  saveTelegramInfo,
  markOwnerVerified,
  saveCredentials,
  clearCredentials,
  getWorkerCredentials,
};
