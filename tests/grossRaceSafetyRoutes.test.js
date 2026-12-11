'use strict';

/**
 * The routes behind Samsara events on the race screens
 * (server/routes/grossRaceSafetyRoutes.js): NOT public — a 404 without the
 * screen link's key, a clip only for its token, the example and the settings
 * behind the full-admin sign-in, and the key never in a log line.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createGrossRaceSafetyRoutes } = require('../server/routes/grossRaceSafetyRoutes');
const keys = require('../services/grossRace/screenKey');

const ENV = { INTEGRATION_SECRET_KEY: 'a-test-integration-secret-of-enough-length' };
const GOOD = 'k'.repeat(32);

function fakeFeed(t) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'race-route-')), 'clip.mp4');
  fs.writeFileSync(file, 'mp4');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const calls = { invalidated: 0 };
  return {
    calls,
    screenAllowed: async (key) => key === GOOD,
    screenEvents: async () => ({ enabled: true, events: [{ key: 'abc' }], map: null }),
    latestEvent: async () => ({ event: { key: 'abc' }, videoStatus: 'ready', map: null }),
    clipFile: (key, token) => (key === 'aaaa1111bbbb2222cccc3333' && token === 'ok' ? file : null),
    invalidateSettings: () => { calls.invalidated += 1; },
    noteScreen: (view) => { calls.seen = view; },
    screensSeen: () => ({ dispatchers: '2026-12-09T20:20:00.000Z', teams: null }),
    replayLatest: async () => calls.replayAnswer || { replay: { id: 'r1', event: { key: 'abc' }, until: 'x' }, reason: null },
  };
}

function fakeDb() {
  const state = { settings: { enabled: true, hiddenBehaviors: ['unsafeParking'], screenKeyHash: null }, saved: [] };
  return {
    state,
    getSafetySettings: async () => state.settings,
    behaviorCounts: async () => [{ behavior: 'followingDistance', count: 180 }],
    saveSafetySettings: async (value, meta) => { state.saved.push({ value, meta }); state.settings = { ...state.settings, ...value }; },
    saveScreenKey: async (made) => {
      state.settings = { ...state.settings, screenKeyHash: made.hash, screenKeyEncrypted: made.encrypted, screenKeyFingerprint: made.fingerprint, screenKeyCreatedAt: '2026-12-09T20:00:00Z' };
    },
  };
}

function serve(t, { feed = fakeFeed(t), db = fakeDb(), admin = true, env = ENV } = {}) {
  const app = express();
  const authMiddleware = (req, res, next) => {
    if (!admin) return res.status(401).json({ error: 'Sign in' });
    req.admin = { username: 'tester' };
    return next();
  };
  app.use(createGrossRaceSafetyRoutes({ feed, db, authMiddleware, env }));
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}`, feed, db };
}

test('a screen without the link\'s key gets a plain 404; with it, the events', async (t) => {
  const { base } = serve(t);
  assert.equal((await fetch(`${base}/api/gross-race/safety`)).status, 404);
  assert.equal((await fetch(`${base}/api/gross-race/safety`, { headers: { 'X-Screen-Key': 'w'.repeat(32) } })).status, 404);
  const res = await fetch(`${base}/api/gross-race/safety?view=teams`, { headers: { 'X-Screen-Key': GOOD } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await res.json()).events, [{ key: 'abc' }]);
});

test('a clip only for its token, as an uncached MP4', async (t) => {
  const { base } = serve(t);
  assert.equal((await fetch(`${base}/api/gross-race/safety/clip/aaaa1111bbbb2222cccc3333?t=bad`)).status, 404);
  const res = await fetch(`${base}/api/gross-race/safety/clip/aaaa1111bbbb2222cccc3333?t=ok`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(await res.text(), 'mp4');
});

test('the settings and Display need the full-admin sign-in; the example is public (the owner, 11 December 2026)', async (t) => {
  const { base } = serve(t, { admin: false });
  for (const [method, route] of [['GET', 'settings'], ['PUT', 'settings'], ['POST', 'screen-link'], ['POST', 'replay'], ['GET', 'screens']]) {
    assert.equal((await fetch(`${base}/api/gross-race/safety/${route}`, { method })).status, 401, route);
  }
  const example = await fetch(`${base}/api/gross-race/safety/latest`);
  assert.equal(example.status, 200, 'no sign-in needed');
  assert.equal(example.headers.get('cache-control'), 'no-store');
  assert.equal((await example.json()).videoStatus, 'ready');
});

test('settings: the behaviours with their counts, a checked save, and the link shown to the admin', async (t) => {
  const { base, db, feed } = serve(t);
  const view = await (await fetch(`${base}/api/gross-race/safety/settings`)).json();
  assert.equal(view.ready, true);
  assert.deepEqual(view.link, { exists: false, key: null, createdAt: null, canCreate: true });
  const following = view.behaviors.find((b) => b.behavior === 'followingDistance');
  assert.deepEqual(following, { behavior: 'followingDistance', label: 'Following too close', last30Days: 180 });
  assert.ok(view.behaviors.some((b) => b.behavior === 'crash'), 'common behaviours are offered before Samsara reports one');

  const put = (body) => fetch(`${base}/api/gross-race/safety/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await put({ enabled: 'yes', hiddenBehaviors: [] })).status, 400);
  assert.equal((await put({ enabled: true, hiddenBehaviors: ['<b>'] })).status, 400);
  assert.equal((await put({ enabled: false, hiddenBehaviors: ['crash', 'crash'] })).status, 200);
  assert.deepEqual(db.state.saved, [{ value: { enabled: false, hiddenBehaviors: ['crash'] }, meta: { by: 'tester' } }]);
  assert.equal(feed.calls.invalidated, 1);

  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  let made;
  try {
    made = await (await fetch(`${base}/api/gross-race/safety/screen-link`, { method: 'POST' })).json();
  } finally {
    console.log = original;
  }
  assert.equal(made.link.exists, true);
  assert.match(made.link.key, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(db.state.settings.screenKeyHash, keys.sha256(made.link.key));
  assert.ok(!db.state.settings.screenKeyEncrypted.includes(made.link.key));
  assert.ok(logs.length > 0 && logs.every((line) => !line.includes(made.link.key)), 'the key is never logged');
  assert.equal(feed.calls.invalidated, 2);
});

test('no INTEGRATION_SECRET_KEY: no link can be made, and the page is told why', async (t) => {
  const { base, db } = serve(t, { env: {} });
  const res = await fetch(`${base}/api/gross-race/safety/screen-link`, { method: 'POST' });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /INTEGRATION_SECRET_KEY/);
  assert.equal(db.state.settings.screenKeyHash, null);
  const view = await (await fetch(`${base}/api/gross-race/safety/settings`)).json();
  assert.equal(view.link.canCreate, false);
});

test('before the migration has run, the settings say so', async (t) => {
  const db = { ...fakeDb(), getSafetySettings: async () => null };
  const { base } = serve(t, { db });
  assert.deepEqual(await (await fetch(`${base}/api/gross-race/safety/settings`)).json(), { ready: false });
});

test('Display: the button answers with what was sent and the screens; a refusal says why', async (t) => {
  const { base, feed } = serve(t);
  const sent = await fetch(`${base}/api/gross-race/safety/replay`, { method: 'POST' });
  assert.equal(sent.status, 200);
  const body = await sent.json();
  assert.equal(body.replay.id, 'r1');
  assert.deepEqual(body.screens, { dispatchers: '2026-12-09T20:20:00.000Z', teams: null });

  for (const [reason, status, words] of [['off', 409, /switched off/], ['none', 404, /No Samsara event/], ['no_video', 404, /no road video yet/]]) {
    feed.calls.replayAnswer = { replay: null, reason };
    const res = await fetch(`${base}/api/gross-race/safety/replay`, { method: 'POST' });
    assert.equal(res.status, status, reason);
    assert.match((await res.json()).error, words);
  }
  const screens = await (await fetch(`${base}/api/gross-race/safety/screens`)).json();
  assert.deepEqual(screens, { screens: { dispatchers: '2026-12-09T20:20:00.000Z', teams: null } });
});

test('a keyed screen\'s board is noted; a refused one is not', async (t) => {
  const { base, feed } = serve(t);
  await fetch(`${base}/api/gross-race/safety?view=dispatchers`, { headers: { 'X-Screen-Key': 'w'.repeat(32) } });
  assert.equal(feed.calls.seen, undefined);
  await fetch(`${base}/api/gross-race/safety?view=dispatchers`, { headers: { 'X-Screen-Key': GOOD } });
  assert.equal(feed.calls.seen, 'dispatchers');
});
