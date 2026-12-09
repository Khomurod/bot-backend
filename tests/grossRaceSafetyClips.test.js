'use strict';

/**
 * The road-camera clip of a Samsara safety event for the race screens
 * (services/grossRace/safetyClips.js): never the driver-facing camera, only
 * Samsara's own hosts, GET only (a camera is never asked for footage from
 * here), a size limit, a retry each minute and a give-up after twenty.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createClipStore, findRoadClipUrl, roadUrlFromEvent, roadUrlFromMedia, isTrustedClipUrl, RETRY_MS, GIVE_UP_MS,
} = require('../services/grossRace/safetyClips');

const ROAD = 'https://samsara-driver-media-upload.s3.us-west-2.amazonaws.com/road.mp4?sig=1';
const CAB = 'https://samsara-driver-media-upload.s3.us-west-2.amazonaws.com/cab.mp4?sig=2';
const CFG = { enabled: true, apiKey: 'test-key', apiBase: 'https://api.samsara.com', maxVideoMegabytes: 1 };
const EVENT = { samsaraEventId: '281475003766008-1783011831230', vehicleId: '2814750', occurredAt: '2026-12-09T20:14:05Z' };
const quiet = { warn() {}, log() {} };

function json(body) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('the road camera only: a driver-facing row, an unnamed camera and the inward URL are never taken', () => {
  assert.equal(roadUrlFromEvent({ media: [{ input: 'dashcamDriverFacing', url: CAB }, { input: 'dashcamRoadFacing', url: ROAD }] }), ROAD);
  assert.equal(roadUrlFromEvent({ detectedStreams: [{ input: 'MEDIA_INPUT_SECONDARY', url: CAB }, { input: 'MEDIA_INPUT_PRIMARY', url: ROAD }] }), ROAD);
  assert.equal(roadUrlFromEvent({ media: [{ url: CAB }], downloadInwardVideoUrl: CAB }), null);
  assert.equal(roadUrlFromEvent({ media: [{ input: 'dashcamDriverFacing', url: CAB }], downloadForwardVideoUrl: ROAD }), ROAD);
  assert.equal(roadUrlFromMedia([{ input: 'dashcamDriverFacing', urlInfo: { url: CAB } }, { input: 'dashcamRoadFacing', mediaType: 'videoHighRes', urlInfo: { url: ROAD } }]), ROAD);
  assert.equal(roadUrlFromMedia([{ input: 'dashcamRoadFacing', mediaType: 'image', url: ROAD }]), null);
});

test('only Samsara\'s own hosts, over https', () => {
  assert.equal(isTrustedClipUrl(ROAD), true);
  assert.equal(isTrustedClipUrl('https://media.samsara.com/x.mp4'), true);
  assert.equal(isTrustedClipUrl('https://d1.cloudfront.net/x.mp4'), true);
  assert.equal(isTrustedClipUrl('http://media.samsara.com/x.mp4'), false);
  assert.equal(isTrustedClipUrl('https://evil.example.com/x.mp4'), false);
  assert.equal(isTrustedClipUrl('https://bucket.s3.amazonaws.com/x.mp4'), false);
  assert.equal(isTrustedClipUrl('not a url'), false);
});

test('the clip is found in the event window for its truck, then in the camera\'s media list; GET only', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', auth: init.headers && init.headers.Authorization });
    if (String(url).includes('/fleet/safety-events')) return json({ data: [{ id: 'another', downloadForwardVideoUrl: CAB }, { id: EVENT.samsaraEventId }] });
    return json({ data: { media: [{ input: 'dashcamRoadFacing', mediaType: 'videoHighRes', urlInfo: { url: ROAD } }] } });
  };
  assert.equal(await findRoadClipUrl(EVENT, CFG, fetchImpl), ROAD);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.method === 'GET' && c.auth === 'Bearer test-key'));
  const window = new URL(calls[0].url);
  assert.equal(window.pathname, '/fleet/safety-events');
  assert.equal(window.searchParams.get('vehicleIds'), EVENT.vehicleId);
  assert.equal(window.searchParams.get('startTime'), '2026-12-09T20:09:05.000Z');
  const media = new URL(calls[1].url);
  assert.equal(media.pathname, '/cameras/media');
  assert.deepEqual(media.searchParams.getAll('inputs'), ['dashcamRoadFacing']);
  assert.ok(!calls.some((c) => c.url.includes('/retrieval')), 'never asks a camera for footage');
});

test('a speeding event from the v2 stream is read by its id', async () => {
  const calls = [];
  const id = '0f1e2d3c-4b5a-4968-8776-655443322110';
  const fetchImpl = async (url) => { calls.push(String(url)); return json({ data: [{ id, media: [{ input: 'dashcamRoadFacing', url: ROAD }] }] }); };
  assert.equal(await findRoadClipUrl({ ...EVENT, samsaraEventId: id }, CFG, fetchImpl), ROAD);
  assert.equal(new URL(calls[0]).searchParams.get('safetyEventIds'), id);
});

function storeWith(t, { fetchImpl, now, keep, getConfig = async () => CFG }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'race-safety-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, store: createClipStore({ dir, fetchImpl, getConfig, now, keep, log: quiet }) };
}

test('a found clip is downloaded once into the private folder and served from there', async (t) => {
  let downloads = 0;
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://api.samsara.com')) return json({ data: [{ id: EVENT.samsaraEventId, downloadForwardVideoUrl: ROAD }] });
    downloads += 1;
    return new Response(Buffer.from('fake mp4 bytes'), { status: 200 });
  };
  const at = Date.parse(EVENT.occurredAt) + 60_000;
  const { dir, store } = storeWith(t, { fetchImpl, now: () => at });
  const state = await store.ensure(EVENT, 'abc123', { wait: true });
  assert.equal(state.status, 'ready');
  assert.equal(path.dirname(state.file), dir);
  assert.equal(fs.readFileSync(state.file, 'utf8'), 'fake mp4 bytes');
  await store.ensure(EVENT, 'abc123', { wait: true });
  assert.equal(downloads, 1);
});

test('a clip over the limit is refused and leaves no file behind', async (t) => {
  const fetchImpl = async (url) => (String(url).startsWith('https://api.samsara.com')
    ? json({ data: [{ id: EVENT.samsaraEventId, downloadForwardVideoUrl: ROAD }] })
    : new Response(Buffer.alloc(2 * 1024 * 1024), { status: 200 }));
  const { dir, store } = storeWith(t, { fetchImpl, now: () => Date.parse(EVENT.occurredAt) });
  const state = await store.ensure(EVENT, 'big1', { wait: true });
  assert.equal(state.status, 'pending');
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('no clip yet: looked for again after a minute, given up twenty minutes after the event', async (t) => {
  let clock = Date.parse(EVENT.occurredAt);
  let looks = 0;
  const fetchImpl = async () => { looks += 1; return json({ data: [] }); };
  const { store } = storeWith(t, { fetchImpl, now: () => clock });
  await store.ensure(EVENT, 'k1', { wait: true });
  const first = looks;
  await store.ensure(EVENT, 'k1', { wait: true });
  assert.equal(looks, first, 'not again within the minute');
  clock += RETRY_MS;
  await store.ensure(EVENT, 'k1', { wait: true });
  assert.ok(looks > first);
  clock = Date.parse(EVENT.occurredAt) + GIVE_UP_MS + RETRY_MS;
  assert.equal((await store.ensure(EVENT, 'k1', { wait: true })).status, 'none');
});

test('a clip on another host is refused, and only the newest clips are kept', async (t) => {
  const evil = await (async () => {
    const fetchImpl = async () => json({ data: [{ id: EVENT.samsaraEventId, downloadForwardVideoUrl: 'https://evil.example.com/x.mp4' }] });
    const { store } = storeWith(t, { fetchImpl, now: () => Date.parse(EVENT.occurredAt) });
    return store.ensure(EVENT, 'evil', { wait: true });
  })();
  assert.equal(evil.status, 'none');

  let tick = Date.parse(EVENT.occurredAt);
  const fetchImpl = async (url) => (String(url).startsWith('https://api.samsara.com')
    ? json({ data: [{ id: EVENT.samsaraEventId, downloadForwardVideoUrl: ROAD }] })
    : new Response(Buffer.from('x'), { status: 200 }));
  const { dir, store } = storeWith(t, { fetchImpl, now: () => { tick += 1; return tick; }, keep: 2 });
  for (const key of ['a1', 'a2', 'a3']) await store.ensure(EVENT, key, { wait: true });
  assert.equal(store.stateOf('a1').status, 'none');
  assert.equal(store.stateOf('a3').status, 'ready');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['clip-a2.mp4', 'clip-a3.mp4']);
});

test('Samsara not connected: nothing is asked, the event stays pending', async (t) => {
  let asked = 0;
  const { store } = storeWith(t, { fetchImpl: async () => { asked += 1; return json({}); }, now: () => Date.parse(EVENT.occurredAt), getConfig: async () => ({ enabled: true, apiKey: '' }) });
  assert.equal((await store.ensure(EVENT, 'k2', { wait: true })).status, 'pending');
  assert.equal(asked, 0);
});
