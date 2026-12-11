'use strict';

/**
 * Recruiter Assistant HTTP: the worker's internal routes (loopback + the
 * running worker's token, else 404; no credential in what the worker reads;
 * a reported decision recorded and told once) and the admin routes (super
 * administrators only; credentials never in any answer). Real stores over a
 * fake pool. docs/architecture/recruiter-assistant.md. Made-up values.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { createFakePool, defaultRow } = require('./helpers/recruiterAssistantFakePool');

process.env.JWT_SECRET ||= 'test-secret';
process.env.DATABASE_URL ||= 'postgresql://localhost:5432/unused_in_this_test';
process.env.INTEGRATION_SECRET_KEY = 'a-made-up-integration-key-for-tests';

const ROOT = path.resolve(__dirname, '..');
const fake = createFakePool();
const poolFile = require.resolve(path.resolve(ROOT, 'database/pool.js'));
require.cache[poolFile] = { id: poolFile, filename: poolFile, loaded: true, exports: fake };

const settingsStore = require('../database/recruiterAssistant/settings');
const { createRecruiterAssistantInternalRouter } = require('../server/routes/recruiterAssistantInternalRoutes');
const { createRecruiterAssistantSettingsRouter } = require('../server/routes/settings/recruiterAssistantRoutes');

const TOKEN = 'f'.repeat(64);
const reconciled = [];
const fakeWorker = {
  isWorkerToken: (t) => t === TOKEN,
  noteWorkerHeartbeat: () => {},
  workerStatus: () => ({ running: false }),
  reconcileRecruiterAssistant: async (reason) => { reconciled.push(reason); },
  probeTelegram: async () => { reconciled.push('probe'); return 'started'; },
  refreshRequested: () => false,
  noteTelegramInfo: () => {},
};
const told = [];
const telegram = { sendMessage: async (...args) => { told.push(args); return { message_id: 1 }; } };
const CREDS = {
  telegramApiId: '123456', telegramApiHash: 'ab'.repeat(16),
  telegramSession: `1${'B'.repeat(200)}=`, anthropicKey: 'sk-ant-made-up-test-key-000000000000wxyz',
};

async function withServer(fn, { role = 'super_admin' } = {}) {
  const app = express();
  app.use(express.json());
  app.use('/internal', createRecruiterAssistantInternalRouter({ telegram, worker: fakeWorker }));
  app.use('/s', createRecruiterAssistantSettingsRouter({
    authMiddleware: (req, res, next) => { req.admin = { id: 5, role_keys: [role] }; next(); }, telegram, worker: fakeWorker,
  }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  try { await fn(call); } finally { server.close(); }
}

const asWorker = { 'X-RA-Token': TOKEN };

test.beforeEach(() => {
  fake.db.row = defaultRow();
  fake.db.events.length = 0;
  fake.db.lessons = [];
  fake.db.examples = [];
  told.length = 0;
  reconciled.length = 0;
  settingsStore.invalidateCache();
});

test('the internal routes answer 404 without the running worker\'s token', async () => {
  await withServer(async (call) => {
    assert.equal((await call('GET', '/internal/settings')).status, 404);
    assert.equal((await call('GET', '/internal/settings', null, { 'X-RA-Token': 'nope' })).status, 404);
    assert.equal((await call('POST', '/internal/events', { eventKey: 'k' })).status, 404);
  });
});

test('the worker reads its settings and today\'s spend, never a credential', async () => {
  await settingsStore.saveCredentials(CREDS, 1);
  await withServer(async (call) => {
    const res = await call('GET', '/internal/settings', null, asWorker);
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, 'off');
    assert.equal(res.body.spentTodayUsd, 0);
    const text = JSON.stringify(res.body);
    for (const value of Object.values(CREDS)) assert.ok(!text.includes(value));
    assert.ok(!/encrypted|credentials/.test(text));
  });
});

test('a reported decision is recorded and told to the owner once, retries included', async () => {
  fake.db.row.owner_telegram_id = '777';
  const event = {
    eventKey: 'abc123', source: 'chat', chatId: '-100555', chatTitle: 'Recruiter A', messageIds: ['42'],
    outcome: 'decided', action: 'reply', draft: { messages: ['still available?'], secret: 'dropped' },
    reason: 'fits', model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 50, costUsd: 0.0025,
  };
  await withServer(async (call) => {
    const first = await call('POST', '/internal/events', event, asWorker);
    const again = await call('POST', '/internal/events', event, asWorker);
    assert.deepEqual(first.body, { inserted: true, notified: true });
    assert.deepEqual(again.body, { inserted: false, notified: false });
    assert.equal(told.length, 1);
    assert.equal(told[0][0], '777');
    assert.match(told[0][1], /still available\?/);
    assert.equal(fake.db.events.length, 1);
    assert.equal(fake.db.events[0].mode, 'off', 'the mode recorded is the hub\'s own setting');
    assert.deepEqual(fake.db.events[0].draft, { messages: ['still available?'] });
  });
});

test('a malformed report is refused, and a filter summary is recorded but not told', async () => {
  fake.db.row.owner_telegram_id = '777';
  await withServer(async (call) => {
    const bad = await call('POST', '/internal/events', { eventKey: 'x y', source: 'chat', outcome: 'decided' }, asWorker);
    assert.equal(bad.status, 400);
    const quiet = await call('POST', '/internal/events', {
      eventKey: 'scan-1', source: 'scan', chatId: '-100555', outcome: 'filtered', reason: '3 new posts; 3 dropped',
    }, asWorker);
    assert.deepEqual(quiet.body, { inserted: true, notified: false });
    assert.equal(told.length, 0);
  });
});

test('cursors only move forward, and a malformed one is refused', async () => {
  await withServer(async (call) => {
    assert.equal((await call('PUT', '/internal/cursors', { chatId: '-100555', lastMessageId: '10' }, asWorker)).body.lastMessageId, '10');
    assert.equal((await call('PUT', '/internal/cursors', { chatId: '-100555', lastMessageId: '7' }, asWorker)).body.lastMessageId, '10');
    assert.equal((await call('PUT', '/internal/cursors', { chatId: 'abc', lastMessageId: '7' }, asWorker)).status, 400);
    assert.deepEqual((await call('GET', '/internal/cursors', null, asWorker)).body, { cursors: { '-100555': '10' } });
  });
});

test('the admin page is for super administrators only', async () => {
  await withServer(async (call) => {
    assert.equal((await call('GET', '/s/recruiter-assistant')).status, 403);
    assert.equal((await call('PUT', '/s/recruiter-assistant/credentials', CREDS)).status, 403);
  }, { role: 'admin' });
});

test('credentials go in and never come out; every save reconciles the worker', async () => {
  await withServer(async (call) => {
    const saved = await call('PUT', '/s/recruiter-assistant/credentials', CREDS);
    assert.equal(saved.status, 200);
    const read = await call('GET', '/s/recruiter-assistant');
    for (const body of [saved.body, read.body]) {
      const text = JSON.stringify(body);
      for (const value of Object.values(CREDS)) assert.ok(!text.includes(value));
    }
    assert.equal(read.body.settings.credentials.anthropicKeyLast4, 'wxyz');
    assert.deepEqual(reconciled, ['settings', 'probe'], 'a saved login is read at once for its folders');
    const refused = await call('PUT', '/s/recruiter-assistant', { mode: 'shadow' });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /Before switching on/);
  });
});

test('nothing is sent before an owner is saved, and the test message proves the owner', async () => {
  await withServer(async (call) => {
    assert.equal((await call('POST', '/s/recruiter-assistant/test-message')).status, 400);
    await call('PUT', '/s/recruiter-assistant', { ownerTelegramId: '777' });
    const ok = await call('POST', '/s/recruiter-assistant/test-message');
    assert.equal(ok.body.ok, true);
    assert.ok(ok.body.settings.ownerVerifiedAt);
    assert.equal(told[0][0], '777');
  });
});

test('the worker reports who is logged in and the folders; the owner is taken from the login', async () => {
  await withServer(async (call) => {
    const bad = await call('POST', '/internal/telegram-info', { me: { id: 'x' }, folders: 'all' }, asWorker);
    assert.equal(bad.status, 400);
    const ok = await call('POST', '/internal/telegram-info', {
      me: { id: '777', name: 'Owner', username: 'owner_u' },
      folders: [{ id: 5, title: '3rd parties', groups: 6, people: 95 }, { id: 9, title: 'Driver offers', groups: 2, people: 0 }, { id: 0 }],
    }, asWorker);
    assert.equal(ok.status, 200);
    const page = await call('GET', '/s/recruiter-assistant');
    assert.deepEqual(page.body.settings.telegramInfo.folders.map((f) => f.title), ['3rd parties', 'Driver offers']);
    assert.equal(page.body.settings.ownerTelegramId, '777');
    assert.equal(page.body.settings.ownerVerifiedAt, null, 'still has to be reached by the test message');
  });
});

test('Refresh reads the folders again', async () => {
  await withServer(async (call) => {
    const res = await call('POST', '/s/recruiter-assistant/refresh-telegram');
    assert.equal(res.status, 200);
    assert.equal(res.body.outcome, 'started');
  });
});

test('learning: the worker reads the lessons with its settings, keeps past answers once, and the page removes a lesson', async () => {
  const learningStore = require('../database/recruiterAssistant/learning');
  await learningStore.addLesson('bot', 'never call a recruiter bro', 'Draft: hi bro');
  const pair = { chatId: '501', ownerMessageId: '7', saidAt: '2026-12-01T10:00:00Z', recruiterText: 'solo driver?', ownerReply: 'send CDL' };
  await withServer(async (call) => {
    const s = await call('GET', '/internal/settings', null, asWorker);
    assert.match(s.body.lessonsText, /#1 \(\d{4}-\d\d-\d\d\): never call a recruiter bro/);
    assert.match(s.body.lessonsText, /Draft: hi bro/);
    assert.deepEqual((await call('POST', '/internal/examples', { pairs: [pair, pair] }, asWorker)).body, { added: 1, corrections: 0 });
    assert.deepEqual((await call('POST', '/internal/examples', { pairs: [pair] }, asWorker)).body, { added: 0, corrections: 0 });
    assert.equal((await call('POST', '/internal/examples', { pairs: 'all' }, asWorker)).status, 400);
    assert.equal((await call('GET', '/internal/examples')).status, 404, 'only the running worker');
    const got = await call('GET', '/internal/examples', null, asWorker);
    assert.equal(got.body.count, 1);
    assert.equal(got.body.examples[0].ownerReply, 'send CDL');
    assert.deepEqual(got.body.exclude, []);
    const page = await call('GET', '/s/recruiter-assistant');
    assert.equal(page.body.learning.lessons.length, 1);
    assert.equal(page.body.learning.examples.count, 1);
    const removed = await call('DELETE', '/s/recruiter-assistant/lessons/1');
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body.learning.lessons, []);
    assert.equal((await call('GET', '/internal/settings', null, asWorker)).body.lessonsText, '');
    assert.equal((await call('DELETE', '/s/recruiter-assistant/lessons/abc')).status, 400);
  });
});
