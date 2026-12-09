/**
 * Samsara events on the race screens against a real PostgreSQL
 * (migration 0125, database/grossRaceSafety.js): the settings row starts on,
 * with unsafe parking hidden and no screen link; saves; the last half hour of
 * `driver_safety_events`, oldest first; the newest event; the counts per
 * behaviour for the settings page.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');
const { POOL_PATH, purgeDataLayer } = require('./helpers/purgeDataLayer');

const ALL_MIGRATIONS = allMigrationsSql();

function bind(harness) {
  purgeDataLayer([]);
  require.cache[POOL_PATH] = {
    id: POOL_PATH, filename: POOL_PATH, loaded: true, exports: { pool: harness.pool, query: harness.query, ping: async () => true },
  };
  try {
    return require('../database/grossRaceSafety');
  } finally {
    delete require.cache[POOL_PATH];
    purgeDataLayer([]);
  }
}

async function addEvent(h, id, behavior, minutesAgo, extra = {}) {
  await h.query(
    `INSERT INTO driver_safety_events (samsara_event_id, vehicle_id, unit_number, driver_name, behavior, speed_mph,
       g_force, occurred_at, lat, lng)
     VALUES ($1, 'veh-1', '2417', 'Test Driver', $2, $3, 0.5, NOW() - make_interval(mins => $4::int), 35.2, -101.7)`,
    [id, behavior, 'speed' in extra ? extra.speed : 58, minutesAgo],
  );
}

test('the settings row: on, unsafe parking hidden, no link; saves and a new link', { skip: skipWithoutPg() }, async (t) => {
  const h = await createPgHarness(t, { extraDdl: ALL_MIGRATIONS });
  const db = bind(h);
  const first = await db.getSafetySettings();
  assert.equal(first.enabled, true);
  assert.deepEqual(first.hiddenBehaviors, ['unsafeParking']);
  assert.equal(first.screenKeyHash, null);

  const saved = await db.saveSafetySettings({ enabled: false, hiddenBehaviors: ['crash', 'harshTurn'] }, { by: 'tester' });
  assert.equal(saved.enabled, false);
  assert.deepEqual(saved.hiddenBehaviors, ['crash', 'harshTurn']);
  assert.equal(saved.updatedBy, 'tester');

  const keyed = await db.saveScreenKey({ hash: 'a'.repeat(64), encrypted: 'iv.tag.cipher', fingerprint: 'fp' }, { by: 'tester' });
  assert.equal(keyed.screenKeyHash, 'a'.repeat(64));
  assert.ok(keyed.screenKeyCreatedAt);
  assert.equal(keyed.enabled, false, 'a new link leaves the other settings alone');
  const { rows } = await h.query('SELECT COUNT(*)::int AS n FROM gross_race_safety_settings');
  assert.equal(rows[0].n, 1);
});

test('the last half hour, oldest first; the newest event; counts per behaviour', { skip: skipWithoutPg() }, async (t) => {
  const h = await createPgHarness(t, { extraDdl: ALL_MIGRATIONS });
  const db = bind(h);
  assert.equal(await db.latestSafetyEvent(), null);
  await addEvent(h, 'old-1', 'braking', 90);
  await addEvent(h, 'new-1', 'followingDistance', 20);
  await addEvent(h, 'new-2', 'braking', 5, { speed: null });

  const recent = await db.recentSafetyEvents({ minutes: 30 });
  assert.deepEqual(recent.map((e) => e.samsaraEventId), ['new-1', 'new-2']);
  const [first] = recent;
  assert.equal(first.unitNumber, '2417');
  assert.equal(first.speedMph, 58);
  assert.equal(recent[1].speedMph, null);
  assert.equal(typeof first.occurredAt, 'string');
  assert.ok(Number.isFinite(first.lat) && Number.isFinite(first.lng));

  assert.deepEqual((await db.recentSafetyEvents({ minutes: 30, limit: 1 })).map((e) => e.samsaraEventId), ['new-2']);
  assert.equal((await db.latestSafetyEvent()).samsaraEventId, 'new-2');
  assert.deepEqual((await db.latestShownEvents({ hidden: ['braking'], limit: 3 })).map((e) => e.samsaraEventId), ['new-1']);
  assert.deepEqual((await db.latestShownEvents({ hidden: [], limit: 2 })).map((e) => e.samsaraEventId), ['new-2', 'new-1']);
  assert.deepEqual(await db.behaviorCounts({ days: 30 }), [
    { behavior: 'braking', count: 2 },
    { behavior: 'followingDistance', count: 1 },
  ]);
  const index = await h.query("SELECT 1 FROM pg_indexes WHERE indexname = 'idx_driver_safety_events_occurred'");
  assert.equal(index.rowCount, 1);
});
