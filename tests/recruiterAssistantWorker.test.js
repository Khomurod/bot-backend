'use strict';

/**
 * Recruiter Assistant supervisor (services/recruiterAssistant/worker.js) with
 * a fake store and a fake spawn: it starts only when the settings say so,
 * hands the child a MINIMAL environment, stops it when switched off, does not
 * restart after a configuration exit until the settings are saved, and only
 * the running child's token opens the internal routes. Made-up values.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const READY = {
  mode: 'shadow', paused: false, ownerTelegramId: '1', ownerVerifiedAt: new Date(), rulesText: 'rules',
  scanChatIds: ['-100123'], watchChatIds: [], watchFolderId: null,
  credentials: { telegramApiId: true, telegramApiHash: true, telegramSession: true, anthropicKey: true, unreadable: false, updatedAt: 'v1' },
};
let settings = { ...READY };
let credentials = { telegramApiId: '1', telegramApiHash: 'h', telegramSession: 's', anthropicKey: 'k' };
stub('database/recruiterAssistant/settings.js', {
  getSettings: async () => settings,
  getWorkerCredentials: async () => credentials,
});
stub('services/operations/runLedger.js', { noteHeartbeat: async () => {} });

const worker = require('../services/recruiterAssistant/worker');

function fakeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.exitCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.exitCode = 0; child.emit('exit', 0, 'SIGTERM'); };
  return child;
}

let spawned = [];
function useFakeSpawn() {
  spawned = [];
  worker._setSpawnForTests((bin, args, options) => {
    const child = fakeChild();
    spawned.push({ bin, args, options, child });
    return child;
  });
}

test.beforeEach(() => {
  worker._resetForTests();
  useFakeSpawn();
  settings = { ...READY };
  credentials = { telegramApiId: '1', telegramApiHash: 'h', telegramSession: 's', anthropicKey: 'k' };
});

test('off: nothing is started', async () => {
  settings = { ...READY, mode: 'off' };
  await worker.reconcileRecruiterAssistant('boot');
  assert.equal(spawned.length, 0);
  assert.match(worker.workerStatus().blocked, /switched off/);
});

test('incomplete settings or unreadable credentials: nothing is started, and it says why', async () => {
  settings = { ...READY, rulesText: '' };
  await worker.reconcileRecruiterAssistant('boot');
  assert.equal(spawned.length, 0);
  assert.match(worker.workerStatus().blocked, /hiring rules/);
  settings = { ...READY };
  credentials = null;
  await worker.reconcileRecruiterAssistant('boot');
  assert.equal(spawned.length, 0);
  assert.match(worker.workerStatus().blocked, /cannot be opened/);
});

test('ready: one child, with only the RA_* names and none of the hub secrets', async () => {
  const names = ['BOT_TOKEN', 'DATABASE_URL', 'INTEGRATION_SECRET_KEY'];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  process.env.BOT_TOKEN = 'made-up-bot-token';
  process.env.DATABASE_URL = 'postgresql://secret@host/db';
  process.env.INTEGRATION_SECRET_KEY = 'made-up';
  try {
    await worker.reconcileRecruiterAssistant('boot');
    await worker.reconcileRecruiterAssistant('settings'); // unchanged credentials: still one child
    assert.equal(spawned.length, 1);
    const { env } = spawned[0].options;
    for (const name of ['BOT_TOKEN', 'DATABASE_URL', 'INTEGRATION_SECRET_KEY', 'JWT_SECRET', 'TELEGRAM_BOT_TOKEN']) {
      assert.equal(env[name], undefined, `${name} must not reach the worker`);
    }
    assert.equal(env.RA_TG_SESSION, 's');
    assert.match(env.RA_HUB_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(env.RA_TOKEN, /^[0-9a-f]{64}$/);
    assert.match(spawned[0].args[1], /recruiter-assistant[\\/]main\.py$/);
  } finally {
    for (const n of names) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
    }
  }
});

test('only the running child\'s token opens the internal routes', async () => {
  await worker.reconcileRecruiterAssistant('boot');
  const token = spawned[0].options.env.RA_TOKEN;
  assert.equal(worker.isWorkerToken(token), true);
  assert.equal(worker.isWorkerToken('0'.repeat(64)), false);
  assert.equal(worker.isWorkerToken(''), false);
  spawned[0].child.kill();
  assert.equal(worker.isWorkerToken(token), false);
});

test('switching off stops the child; new credentials restart it with a new token', async () => {
  await worker.reconcileRecruiterAssistant('boot');
  const first = spawned[0];
  settings = { ...READY, credentials: { ...READY.credentials, updatedAt: 'v2' } };
  await worker.reconcileRecruiterAssistant('settings');
  assert.equal(spawned.length, 2);
  assert.notEqual(spawned[1].options.env.RA_TOKEN, first.options.env.RA_TOKEN);
  assert.equal(first.child.exitCode, 0);
  settings = { ...READY, mode: 'off' };
  await worker.reconcileRecruiterAssistant('settings');
  assert.equal(spawned[1].child.exitCode, 0);
  assert.equal(worker.workerStatus().running, false);
});

test('a configuration exit (78) is not restarted until a person saves the settings', async () => {
  await worker.reconcileRecruiterAssistant('boot');
  const child = spawned[0].child;
  child.exitCode = 78;
  child.emit('exit', 78, null);
  assert.equal(worker.workerStatus().restarting, false);
  assert.match(worker.workerStatus().blocked, /configuration problem/);
  await worker.reconcileRecruiterAssistant('restart');
  assert.equal(spawned.length, 1);
  await worker.reconcileRecruiterAssistant('settings');
  assert.equal(spawned.length, 2);
  await worker.stopRecruiterAssistant();
});

test('the heartbeat keeps only plain, short fields', () => {
  worker.noteWorkerHeartbeat({ mode: 'shadow', watchedChats: 4, secret: { a: 1 }, lastEventAt: 'x'.repeat(100) });
  const s = worker.workerStatus().lastStatus;
  assert.deepEqual(Object.keys(s).sort(), ['lastEventAt', 'mode', 'watchedChats']);
  assert.equal(s.lastEventAt.length, 40);
});

test('a probe reads the folders while nothing runs; its token works only while it runs', async () => {
  settings = { ...READY, mode: 'off' };
  assert.equal(await worker.probeTelegram(), 'started');
  const probe = spawned[0];
  assert.ok(probe.args.includes('--probe'));
  assert.equal(worker.isWorkerToken(probe.options.env.RA_TOKEN), true);
  assert.equal(await worker.probeTelegram(), 'busy', 'one probe at a time');
  probe.child.kill();
  assert.equal(worker.isWorkerToken(probe.options.env.RA_TOKEN), false);
});

test('while the worker runs, Refresh asks it instead of logging in a second time', async () => {
  await worker.reconcileRecruiterAssistant('boot');
  assert.equal(await worker.probeTelegram(), 'asked');
  assert.equal(spawned.length, 1);
  assert.equal(worker.refreshRequested(), true);
  worker.noteTelegramInfo();
  assert.equal(worker.refreshRequested(), false);
});

test('the worker is not started while a probe has the login', async () => {
  settings = { ...READY, mode: 'off' };
  await worker.probeTelegram();
  settings = { ...READY };
  await worker.reconcileRecruiterAssistant('settings');
  assert.equal(spawned.length, 1, 'only the probe');
  spawned[0].child.kill(); // the probe ends and asks for a reconcile itself
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(spawned.length, 2);
  assert.ok(!spawned[1].args.includes('--probe'));
});
