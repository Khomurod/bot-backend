'use strict';

/**
 * Recruiter Assistant settings store over a fake pool: credentials are
 * write-only and encrypted ONLY under INTEGRATION_SECRET_KEY (never the
 * DATABASE_URL fallback); leaving Off needs everything; a new owner switches
 * it off. docs/architecture/recruiter-assistant.md. Made-up values.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createFakePool } = require('./helpers/recruiterAssistantFakePool');

process.env.DATABASE_URL ||= 'postgresql://user:pw@localhost:5432/unused_in_this_test';
// The store's flags read this process's key; calls that pass their own env test the other cases.
process.env.INTEGRATION_SECRET_KEY = 'a-made-up-integration-key-for-tests';

const ROOT = path.resolve(__dirname, '..');
const fake = createFakePool();
const poolFile = require.resolve(path.resolve(ROOT, 'database/pool.js'));
require.cache[poolFile] = { id: poolFile, filename: poolFile, loaded: true, exports: fake };

const store = require('../database/recruiterAssistant/settings');
const sharedCrypto = require('../lib/security/sharedIntegrationCrypto');

const KEY_ENV = { INTEGRATION_SECRET_KEY: 'a-made-up-integration-key-for-tests' };
const CREDS = {
  telegramApiId: '123456',
  telegramApiHash: 'ab'.repeat(16),
  telegramSession: `1${'A'.repeat(200)}=`,
  anthropicKey: 'sk-ant-made-up-test-key-000000000000abcd',
};

function reset() {
  fake.db.row = require('./helpers/recruiterAssistantFakePool').defaultRow();
  store.invalidateCache();
}

test('without INTEGRATION_SECRET_KEY nothing secret is stored, even though DATABASE_URL could make a key', async () => {
  reset();
  await assert.rejects(store.saveCredentials(CREDS, 1, { DATABASE_URL: process.env.DATABASE_URL }), /no INTEGRATION_SECRET_KEY/);
  assert.equal(fake.db.row.tg_session_encrypted, null);
});

test('credentials are stored encrypted under the explicit key and never come back', async () => {
  reset();
  const shaped = await store.saveCredentials(CREDS, 1, KEY_ENV);
  const row = fake.db.row;
  for (const column of ['tg_api_id_encrypted', 'tg_api_hash_encrypted', 'tg_session_encrypted', 'anthropic_key_encrypted']) {
    assert.ok(row[column] && !Object.values(CREDS).includes(row[column]), `${column} is ciphertext`);
  }
  assert.equal(row.credentials_fingerprint, sharedCrypto.fingerprint(KEY_ENV));
  assert.equal(sharedCrypto.decryptShared(row.tg_session_encrypted, KEY_ENV), CREDS.telegramSession);
  // The DATABASE_URL-derived key cannot open them.
  assert.equal(sharedCrypto.safeDecryptShared(row.tg_session_encrypted, { DATABASE_URL: process.env.DATABASE_URL }), '');
  const text = JSON.stringify(shaped);
  for (const value of Object.values(CREDS)) assert.ok(!text.includes(value), 'no value in what the store returns');
  assert.equal(shaped.credentials.anthropicKeyLast4, 'abcd');
  assert.equal(shaped.credentials.telegramSession, true);
});

test('only the worker read opens them, and only with the same key', async () => {
  reset();
  await store.saveCredentials(CREDS, 1, KEY_ENV);
  assert.deepEqual(await store.getWorkerCredentials(KEY_ENV), CREDS);
  assert.equal(await store.getWorkerCredentials({ INTEGRATION_SECRET_KEY: 'another-key' }), null);
  assert.equal(await store.getWorkerCredentials({}), null);
});

test('a malformed value is refused in words; an empty field keeps the stored one', async () => {
  reset();
  await assert.rejects(store.saveCredentials({ anthropicKey: 'sk-proj-123' }, 1, KEY_ENV), /starts with "sk-ant-"/);
  await assert.rejects(store.saveCredentials({ telegramApiHash: 'short' }, 1, KEY_ENV), /32 letters/);
  await assert.rejects(store.saveCredentials({}, 1, KEY_ENV), /Nothing to save/);
  await store.saveCredentials(CREDS, 1, KEY_ENV);
  const before = fake.db.row.tg_session_encrypted;
  await store.saveCredentials({ anthropicKey: 'sk-ant-made-up-test-key-111111111111wxyz' }, 1, KEY_ENV);
  assert.equal(fake.db.row.tg_session_encrypted, before);
  assert.equal(fake.db.row.anthropic_key_last4, 'wxyz');
});

test('Shadow is refused until everything is there, then allowed', async () => {
  reset();
  await assert.rejects(store.updateSettings({ mode: 'shadow' }, 1), /Before switching on/);
  await store.saveCredentials(CREDS, 1, KEY_ENV);
  await store.updateSettings({ ownerTelegramId: '777', rulesText: 'rules', scanChatIds: ['-100123'] }, 1);
  await assert.rejects(store.updateSettings({ mode: 'shadow' }, 1), /test message/);
  assert.ok(await store.markOwnerVerified('777'));
  const on = await store.updateSettings({ mode: 'shadow' }, 1);
  assert.equal(on.mode, 'shadow');
  // Stage 4: Auto needs exactly what Shadow needs; its confidence bar is saved like any limit.
  assert.equal(on.autoMinConfidence, 85);
  const auto = await store.updateSettings({ mode: 'auto', autoMinConfidence: 90 }, 1);
  assert.deepEqual([auto.mode, auto.autoMinConfidence], ['auto', 90]);
});

test('a new owner switches it off and needs a new test message; a proof for another person does not count', async () => {
  reset();
  await store.saveCredentials(CREDS, 1, KEY_ENV);
  await store.updateSettings({ ownerTelegramId: '777', rulesText: 'rules', watchFolderId: 4 }, 1);
  await store.markOwnerVerified('777');
  await store.updateSettings({ mode: 'shadow' }, 1);
  const changed = await store.updateSettings({ ownerTelegramId: '888' }, 1);
  assert.equal(changed.mode, 'off');
  assert.equal(changed.ownerVerifiedAt, null);
  assert.equal(await store.markOwnerVerified('777'), null);
});

test('removing the credentials switches it off', async () => {
  reset();
  await store.saveCredentials(CREDS, 1, KEY_ENV);
  const cleared = await store.clearCredentials(1);
  assert.equal(cleared.mode, 'off');
  assert.equal(cleared.credentials.telegramSession, false);
  assert.equal(fake.db.row.tg_session_encrypted, null);
});
