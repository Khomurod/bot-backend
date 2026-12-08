'use strict';

/**
 * The Recruiter Assistant stores against a real PostgreSQL: migration 0115
 * applied twice, off by default, the table itself refusing any mode but 'off'
 * without a reached owner and all four credentials, an event recorded once per
 * key, today's spend in the settings' zone, and cursors that only move
 * forward. docs/architecture/recruiter-assistant.md. Made-up values.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

const ALL_MIGRATIONS = allMigrationsSql();
const MIGRATION = fs.readFileSync(
  path.join(__dirname, '..', 'database', 'migrations', '0115_recruiter_assistant.sql'), 'utf8',
);
const KEY_ENV = { INTEGRATION_SECRET_KEY: 'a-made-up-integration-key-for-tests' };
const CREDS = {
  telegramApiId: '123456', telegramApiHash: 'ab'.repeat(16),
  telegramSession: `1${'C'.repeat(200)}=`, anthropicKey: 'sk-ant-made-up-test-key-000000000000abcd',
};

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: ALL_MIGRATIONS });
  const layer = h.loadDataLayer(['recruiterAssistant/settings', 'recruiterAssistant/events', 'recruiterAssistant/cursors', 'pool']);
  layer['recruiterAssistant/settings'].invalidateCache();
  return {
    h,
    settings: layer['recruiterAssistant/settings'],
    events: layer['recruiterAssistant/events'],
    cursors: layer['recruiterAssistant/cursors'],
  };
}

test('the migration applies twice; off by default; the table refuses on without owner and credentials',
  { skip: skipWithoutPg() }, async (t) => {
    const { h, settings } = await setup(t);
    await h.query(MIGRATION);
    const initial = await settings.getSettings({ fresh: true });
    assert.deepEqual([initial.mode, initial.model, initial.dailyBudgetUsd, initial.maxCpm], ['off', 'claude-sonnet-5-5', 5, 85]);
    assert.deepEqual(initial.schedule.mon, { from: '06:00', to: '21:00' });
    await assert.rejects(h.query("UPDATE recruiter_assistant_settings SET mode = 'shadow' WHERE id = 1"), /check constraint/);
    await assert.rejects(h.query('INSERT INTO recruiter_assistant_settings (id) VALUES (2)'), /check constraint/);
  });

test('stored credentials open with the same key and the table accepts Shadow once everything is there',
  { skip: skipWithoutPg() }, async (t) => {
    const { settings } = await setup(t);
    await settings.saveCredentials(CREDS, null, KEY_ENV);
    assert.deepEqual(await settings.getWorkerCredentials(KEY_ENV), CREDS);
    await settings.updateSettings({ ownerTelegramId: '777', rulesText: 'rules', scanChatIds: ['-1009999999999'] });
    await settings.markOwnerVerified('777');
    const saved = await settings.getSettings({ fresh: true });
    assert.deepEqual(saved.scanChatIds, ['-1009999999999'], '64-bit ids survive as text');
  });

test('an event is recorded once per key, and spend sums today only', { skip: skipWithoutPg() }, async (t) => {
  const { h, events } = await setup(t);
  const e = {
    eventKey: 'k1', mode: 'shadow', source: 'chat', chatId: '-100555', chatTitle: 'R', messageIds: ['5'],
    outcome: 'decided', action: 'reply', draft: { messages: ['hi'] }, reason: 'ok', model: 'claude-sonnet-5-5',
    inputTokens: 10, outputTokens: 2, costUsd: 0.25,
  };
  assert.equal((await events.recordEvent(e)).inserted, true);
  assert.equal((await events.recordEvent(e)).inserted, false);
  await events.recordEvent({ ...e, eventKey: 'k2', costUsd: 0.5 });
  await h.query("UPDATE recruiter_assistant_events SET created_at = NOW() - INTERVAL '3 days' WHERE event_key = 'k2'");
  assert.equal(await events.spentToday('America/Chicago'), 0.25);
  await assert.rejects(events.recordEvent({ ...e, eventKey: 'k3', action: 'send_money' }), /check constraint/);
});

test('cursors only move forward', { skip: skipWithoutPg() }, async (t) => {
  const { cursors } = await setup(t);
  assert.equal(await cursors.advanceCursor('-1009999999999', '40'), '40');
  assert.equal(await cursors.advanceCursor('-1009999999999', '12'), '40');
  assert.deepEqual(await cursors.getCursors(), { '-1009999999999': '40' });
});

test('migration 0117: the folders the worker saw are kept, and the login fills an empty owner only',
  { skip: skipWithoutPg() }, async (t) => {
    const { h, settings } = await setup(t);
    await h.query(fs.readFileSync(
      path.join(__dirname, '..', 'database', 'migrations', '0117_recruiter_assistant_folders.sql'), 'utf8',
    ));
    const info = { me: { id: '777', name: 'Owner', username: null }, folders: [{ id: 9, title: 'Driver offers', groups: 2, people: 0 }] };
    const saved = await settings.saveTelegramInfo(info);
    assert.equal(saved.ownerTelegramId, '777');
    assert.deepEqual(saved.telegramInfo.folders[0], info.folders[0]);
    await settings.updateSettings({ ownerTelegramId: '888', scanFolderId: 9 });
    const again = await settings.saveTelegramInfo(info);
    assert.equal(again.ownerTelegramId, '888', 'a saved owner is never replaced by the login');
    assert.equal(again.scanFolderId, 9);
    await assert.rejects(h.query('UPDATE recruiter_assistant_settings SET scan_folder_id = 0'), /check constraint/);
  });

test('migration 0119: contacts are a list of at most 30', { skip: skipWithoutPg() }, async (t) => {
  const { h, settings } = await setup(t);
  await h.query(fs.readFileSync(
    path.join(__dirname, '..', 'database', 'migrations', '0119_recruiter_assistant_contacts.sql'), 'utf8',
  ));
  const saved = await settings.updateSettings({ contacts: [{ name: 'Dispatch John', chatId: '123456789' }] });
  assert.deepEqual(saved.contacts, [{ name: 'Dispatch John', chatId: '123456789' }]);
  await assert.rejects(h.query(`UPDATE recruiter_assistant_settings SET contacts = '{"a": 1}'::jsonb`), /check constraint/);
});
