'use strict';

/**
 * The race screens' secret link (services/grossRace/screenKey.js) and the
 * names and choice of Samsara behaviours (services/grossRace/safetyLabels.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const keys = require('../services/grossRace/screenKey');
const labels = require('../services/grossRace/safetyLabels');

const ENV = { INTEGRATION_SECRET_KEY: 'a-test-integration-secret-of-enough-length' };
const OTHER_ENV = { INTEGRATION_SECRET_KEY: 'another-test-integration-secret-entirely' };

function stored(made) {
  return { screenKeyHash: made.hash, screenKeyEncrypted: made.encrypted, screenKeyFingerprint: made.fingerprint };
}

test('a link is made only under INTEGRATION_SECRET_KEY, never its fallback', () => {
  assert.equal(keys.canStoreKey({}), false);
  assert.equal(keys.canStoreKey({ DATABASE_URL: 'postgres://u:p@h/db' }), false);
  assert.throws(() => keys.newScreenKey({ DATABASE_URL: 'postgres://u:p@h/db' }), { code: 'NO_KEY_MATERIAL' });
  const made = keys.newScreenKey(ENV);
  assert.match(made.key, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(made.hash, keys.sha256(made.key));
  assert.ok(!made.encrypted.includes(made.key));
  assert.notEqual(keys.newScreenKey(ENV).key, made.key);
});

test('the stored link opens again under the same key, and not under another', () => {
  const made = keys.newScreenKey(ENV);
  assert.equal(keys.openScreenKey(stored(made), ENV), made.key);
  assert.equal(keys.openScreenKey(stored(made), OTHER_ENV), null);
  assert.equal(keys.openScreenKey(stored(made), {}), null);
  assert.equal(keys.openScreenKey({ ...stored(made), screenKeyHash: keys.sha256('something else') }, ENV), null);
});

test('a screen\'s key is checked against the hash; anything else is refused', () => {
  const made = keys.newScreenKey(ENV);
  const settings = stored(made);
  assert.equal(keys.keyMatches(made.key, settings), true);
  assert.equal(keys.keyMatches(`${made.key.slice(0, -1)}A`, settings), made.key.endsWith('A'));
  for (const bad of [undefined, null, '', 'short', 42, `${made.key}!`]) assert.equal(keys.keyMatches(bad, settings), false);
  assert.equal(keys.keyMatches(made.key, { screenKeyHash: null }), false);
  assert.equal(keys.keyMatches(made.key, null), false);
});

test('a clip token opens one clip, for two hours, and never carries the key', () => {
  const now = Date.parse('2026-12-09T20:00:00Z');
  const secret = Buffer.from('test-secret');
  const token = keys.clipToken('aaaa1111bbbb2222cccc3333', { now, secret });
  assert.match(token, /^\d{10}\.[a-f0-9]{32}$/);
  assert.equal(keys.clipTokenMatches(token, 'aaaa1111bbbb2222cccc3333', { now, secret }), true);
  assert.equal(keys.clipTokenMatches(token, 'aaaa1111bbbb2222cccc3334', { now, secret }), false);
  assert.equal(keys.clipTokenMatches(token, 'aaaa1111bbbb2222cccc3333', { now: now + 2 * 3600_000 + 1000, secret }), false);
  assert.equal(keys.clipTokenMatches(token, 'aaaa1111bbbb2222cccc3333', { now, secret: Buffer.from('restarted') }), false);
  const [expires, sig] = token.split('.');
  assert.equal(keys.clipTokenMatches(`${Number(expires) + 99999}.${sig}`, 'aaaa1111bbbb2222cccc3333', { now, secret }), false);
  assert.equal(keys.clipTokenMatches('garbage', 'aaaa1111bbbb2222cccc3333', { now, secret }), false);
});

test('behaviour names for the screens, and which ones they show', () => {
  assert.equal(labels.behaviorLabel('braking'), 'Harsh braking');
  assert.equal(labels.behaviorLabel('followingDistance'), 'Following too close');
  assert.equal(labels.behaviorLabel('someNewThing'), 'Some new thing');
  assert.equal(labels.behaviorLabel('lane_change_unsafe'), 'Lane change unsafe');
  assert.equal(labels.behaviorLabel(''), 'Safety event');
  assert.deepEqual(labels.DEFAULT_HIDDEN, ['unsafeParking']);
  assert.equal(labels.isShown('braking', ['unsafeParking']), true);
  assert.equal(labels.isShown('unsafeParking', ['unsafeParking']), false);
  assert.equal(labels.isShown('brandNew', ['unsafeParking']), true, 'a label Samsara adds later shows by default');
  assert.deepEqual(labels.normaliseHidden(['unsafeParking', 'crash', 'crash']), ['unsafeParking', 'crash']);
  assert.throws(() => labels.normaliseHidden('crash'));
  assert.throws(() => labels.normaliseHidden(['<script>']));
  assert.throws(() => labels.normaliseHidden([42]));
});
