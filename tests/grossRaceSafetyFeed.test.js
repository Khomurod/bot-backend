'use strict';

/**
 * What the race screens are told about Samsara safety events
 * (services/grossRace/safetyFeed.js): only shown behaviours with a clip on the
 * server, never Samsara's ids or addresses, the database read at most every
 * 30 seconds and only when asked, the example page's newest event.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { createSafetyFeed, eventKeyOf } = require('../services/grossRace/safetyFeed');
const keys = require('../services/grossRace/screenKey');

const ENV = { INTEGRATION_SECRET_KEY: 'a-test-integration-secret-of-enough-length' };
const made = keys.newScreenKey(ENV);
const SETTINGS = { enabled: true, hiddenBehaviors: ['unsafeParking'], screenKeyHash: made.hash };
const TILES = () => ({ tileUrl: 'https://tiles.test/{z}/{x}/{y}.png', attribution: 'test' });

function ev(id, behavior, extra = {}) {
  return {
    samsaraEventId: id, vehicleId: 'veh-1', unitNumber: '2417', driverName: 'Test Driver', behavior,
    severity: null, gForce: 0.52, speedMph: 58, postedSpeedMph: 65, occurredAt: '2026-12-09T20:14:05.000Z',
    lat: 35.2, lng: -101.7, ...extra,
  };
}

function setup({ settings = SETTINGS, events = [], ready = [], latest = null, shown = [] } = {}) {
  let clock = Date.parse('2026-12-09T20:20:00Z');
  const reads = { settings: 0, events: 0 };
  const ensured = [];
  const db = {
    getSafetySettings: async () => { reads.settings += 1; return settings; },
    recentSafetyEvents: async () => { reads.events += 1; return events; },
    latestSafetyEvent: async () => { reads.latest = (reads.latest || 0) + 1; return latest; },
    latestShownEvents: async ({ hidden, limit }) => { reads.shown = { hidden, limit }; return shown; },
  };
  const readyKeys = new Set(ready.map(eventKeyOf));
  const clips = {
    ensure: async (event, key, opts = {}) => { ensured.push({ id: event.samsaraEventId, wait: Boolean(opts.wait) }); return { status: readyKeys.has(key) ? 'ready' : 'pending' }; },
    stateOf: (key) => (readyKeys.has(key) ? { status: 'ready', file: `/tmp/clip-${key}.mp4` } : { status: 'pending' }),
  };
  const feed = createSafetyFeed({ db, clips, geocode: async () => 'Amarillo, Texas', tiles: TILES, now: () => clock });
  return { feed, reads, ensured, advance: (ms) => { clock += ms; } };
}

test('only the link\'s key opens the events', async () => {
  const { feed } = setup();
  assert.equal(await feed.screenAllowed(made.key), true);
  assert.equal(await feed.screenAllowed('x'.repeat(32)), false);
  assert.equal(await feed.screenAllowed(undefined), false);
  const none = setup({ settings: { ...SETTINGS, screenKeyHash: null } });
  assert.equal(await none.feed.screenAllowed(made.key), false);
  const before = setup({ settings: null });
  assert.equal(await before.feed.screenAllowed(made.key), false);
});

test('a screen gets the shown behaviours whose clip is ready, and nothing that names Samsara\'s records', async () => {
  const { feed, ensured } = setup({
    events: [ev('e1', 'braking'), ev('e2', 'unsafeParking'), ev('e3', 'crash')],
    ready: ['e1', 'e2'],
  });
  const answer = await feed.screenEvents();
  assert.equal(answer.enabled, true);
  assert.deepEqual(answer.map, TILES());
  assert.equal(answer.events.length, 1);
  const [shown] = answer.events;
  assert.equal(shown.key, eventKeyOf('e1'));
  assert.equal(shown.label, 'Harsh braking');
  assert.equal(shown.driver, 'Test Driver');
  assert.equal(shown.truck, '2417');
  assert.equal(shown.place, 'Amarillo, Texas');
  assert.match(shown.video, new RegExp(`^/api/gross-race/safety/clip/${shown.key}\\?t=\\d{10}\\.[a-f0-9]{32}$`));
  const text = JSON.stringify(answer);
  for (const secret of ['e1', 'veh-1', made.key, made.hash]) assert.ok(!text.includes(`"${secret}"`), secret);
  assert.deepEqual(ensured.map((e) => e.id).sort(), ['e1', 'e3'], 'a hidden behaviour is never looked up');
});

test('switched off: no events, and none looked up', async () => {
  const { feed, ensured } = setup({ settings: { ...SETTINGS, enabled: false }, events: [ev('e1', 'braking')], ready: ['e1'] });
  assert.deepEqual((await feed.screenEvents()).events, []);
  assert.equal(ensured.length, 0);
});

test('the database is read at most every 30 seconds, the settings every minute, sooner after a save', async () => {
  const { feed, reads, advance } = setup({ events: [ev('e1', 'braking')], ready: ['e1'] });
  await feed.screenEvents();
  await feed.screenEvents();
  await feed.screenAllowed(made.key);
  assert.deepEqual(reads, { settings: 1, events: 1 });
  advance(30_000);
  await feed.screenEvents();
  assert.deepEqual(reads, { settings: 1, events: 2 });
  feed.invalidateSettings();
  await feed.screenEvents();
  assert.equal(reads.settings, 2);
});

test('the example page waits for the newest event\'s clip, and says when there is none', async () => {
  const withClip = setup({ latest: ev('e9', 'unsafeParking'), ready: ['e9'] });
  const a = await withClip.feed.latestEvent();
  assert.equal(a.videoStatus, 'ready');
  assert.equal(a.event.label, 'Unsafe parking', 'the example shows the newest event whatever is hidden');
  assert.ok(a.event.video);
  assert.deepEqual(withClip.ensured, [{ id: 'e9', wait: true }]);

  const noClip = setup({ latest: ev('e8', 'braking') });
  const b = await noClip.feed.latestEvent();
  assert.equal(b.videoStatus, 'pending');
  assert.equal(b.event.video, null);

  assert.deepEqual(await setup().feed.latestEvent(), { event: null, videoStatus: null, map: TILES() });
});

test('a clip file only for its own token while it is on disk', async () => {
  const { feed } = setup({ events: [ev('e1', 'braking')], ready: ['e1'] });
  const [shown] = (await feed.screenEvents()).events;
  const token = new URL(shown.video, 'http://x').searchParams.get('t');
  assert.equal(feed.clipFile(shown.key, token), `/tmp/clip-${shown.key}.mp4`);
  assert.equal(feed.clipFile(shown.key, 'nope'), null);
  assert.equal(feed.clipFile(eventKeyOf('e2'), token), null);
  assert.equal(feed.clipFile('../../etc/passwd', token), null);
});

test('the Display page\'s button: the newest shown event with a road clip goes to every keyed screen, for three minutes', async () => {
  const { feed, reads, ensured, advance } = setup({ shown: [ev('n1', 'braking'), ev('n2', 'crash')], ready: ['n2'] });
  const { replay, reason } = await feed.replayLatest();
  assert.equal(reason, null);
  assert.deepEqual(reads.shown, { hidden: ['unsafeParking'], limit: 3 });
  assert.deepEqual(ensured, [{ id: 'n1', wait: true }, { id: 'n2', wait: true }], 'the newest without a clip is passed over');
  assert.equal(replay.event.key, eventKeyOf('n2'));
  assert.ok(replay.event.video);
  const answer = await feed.screenEvents();
  assert.deepEqual(answer.replay, { id: replay.id, event: replay.event });
  advance(3 * 60_000);
  assert.equal((await feed.screenEvents()).replay, null, 'a screen that asks later does not get a stale order');
});

test('the button refuses when switched off, before the migration, with no event or no video', async () => {
  assert.equal((await setup({ settings: { ...SETTINGS, enabled: false } }).feed.replayLatest()).reason, 'off');
  assert.equal((await setup({ settings: null }).feed.replayLatest()).reason, 'not_ready');
  assert.equal((await setup().feed.replayLatest()).reason, 'none');
  assert.equal((await setup({ shown: [ev('n1', 'braking')] }).feed.replayLatest()).reason, 'no_video');
});

test('each board says when it last asked; anything else is ignored', () => {
  const { feed, advance } = setup();
  assert.deepEqual(feed.screensSeen(), { dispatchers: null, teams: null });
  feed.noteScreen('teams');
  advance(5000);
  feed.noteScreen('dispatchers');
  feed.noteScreen('<script>');
  feed.noteScreen(undefined);
  assert.deepEqual(feed.screensSeen(), { dispatchers: '2026-12-09T20:20:05.000Z', teams: '2026-12-09T20:20:00.000Z' });
});

test('the public example holds one answer for 30 seconds, however many open it', async () => {
  const { feed, reads, ensured, advance } = setup({ latest: ev('e9', 'braking'), ready: ['e9'] });
  const [a, b] = await Promise.all([feed.latestEvent(), feed.latestEvent()]);
  await feed.latestEvent();
  assert.equal(reads.latest, 1);
  assert.equal(ensured.length, 1);
  assert.equal(a, b);
  advance(30_000);
  await feed.latestEvent();
  assert.equal(reads.latest, 2);
});
