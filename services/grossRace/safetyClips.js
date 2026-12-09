/**
 * The road-camera clip of a Samsara safety event, for the race screens.
 * docs/architecture/gross-race-safety-events.md.
 *
 * - **Looked up, never requested.** `driver_safety_events` keeps no media
 *   reference (migration 0033), so the clip is found in Samsara by the event:
 *   the /fleet/safety-events window around it (the same read
 *   samsara-integration's recovery uses), then, for a clip uploaded later,
 *   the camera's media list. GET only: asking a camera for footage is
 *   samsara-integration's recovery's job, once per event, and a second
 *   request from here would be the duplicate it was built to prevent.
 * - **The road camera only** (the owner, 9 December 2026). A row marked as
 *   the driver-facing camera is never taken, and neither is a row whose camera
 *   is not named: it could be the cab.
 * - **The signed Samsara address never leaves the server.** It is a credential
 *   with an expiry. The clip is downloaded once into a private temporary
 *   folder and served from there; the newest few are kept, older ones
 *   deleted. Logs name a status or a host, never an address.
 * - A clip not there yet is looked for again every minute, for twenty minutes
 *   after the event (late clips took about six minutes in November 2026);
 *   after that the event has no video and the screens skip it.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const DRIVER_INPUT = /driver|secondary|inward|cab/i;
const ROAD_INPUT = /road|front|primary|forward/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RETRY_MS = 60_000;
const GIVE_UP_MS = 20 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;
const KEEP = 6;

const urlOf = (row) => (row && ((row.urlInfo && row.urlInfo.url) || row.url)) || null;
const inputOf = (row) => String((row && (row.input || row.cameraInput)) || '');
const isVideo = (row) => /video/i.test(String((row && (row.mediaType || row.type)) || 'video'));

function roadRow(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => urlOf(r) && isVideo(r) && !DRIVER_INPUT.test(inputOf(r)));
  return list.find((r) => ROAD_INPUT.test(inputOf(r))) || list.find((r) => /^analog[1-4]$/i.test(inputOf(r))) || null;
}

/** The road camera's clip in a safety event from Samsara's API, or null. Never the driver-facing one. */
function roadUrlFromEvent(event) {
  if (!event || typeof event !== 'object') return null;
  const row = roadRow([...(event.media || []), ...(event.detectedStreams || [])]);
  return urlOf(row) || (typeof event.downloadForwardVideoUrl === 'string' && event.downloadForwardVideoUrl) || null;
}

/** The road camera's clip in a /cameras/media answer, or null. */
function roadUrlFromMedia(rows) {
  return urlOf(roadRow(rows));
}

/** Whether a clip address is Samsara's own (the hosts samsara-integration accepts), over https. */
function isTrustedClipUrl(address) {
  let parsed;
  try { parsed = new URL(address); } catch { return false; }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'api.samsara.com' || host.endsWith('.samsara.com') || host.endsWith('.cloudfront.net')
    || (host.endsWith('.amazonaws.com') && host.includes('samsara'));
}

async function getJson(fetchImpl, address, apiKey) {
  const res = await fetchImpl(address, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Samsara answered HTTP ${res.status}`);
  return res.json();
}

/** One look for the road clip of `event` (a row of driver_safety_events). @returns {Promise<string|null>} */
async function findRoadClipUrl(event, cfg, fetchImpl = fetch) {
  const at = Date.parse(event.occurredAt);
  if (!Number.isFinite(at)) return null;
  const base = String(cfg.apiBase || 'https://api.samsara.com').replace(/\/+$/, '');
  const iso = (ms) => new Date(ms).toISOString();
  if (UUID.test(event.samsaraEventId)) {
    // An event from the v2 stream (speeding): read it by id.
    const json = await getJson(fetchImpl, `${base}/safety-events?safetyEventIds=${encodeURIComponent(event.samsaraEventId)}`, cfg.apiKey);
    const url = roadUrlFromEvent((json.data || [])[0]);
    if (url) return url;
  } else {
    const params = new URLSearchParams({ startTime: iso(at - 5 * 60_000), endTime: iso(at + 5 * 60_000), limit: '100' });
    if (event.vehicleId) params.set('vehicleIds', event.vehicleId);
    const json = await getJson(fetchImpl, `${base}/fleet/safety-events?${params}`, cfg.apiKey);
    const row = (json.data || []).find((r) => String(r.id) === event.samsaraEventId);
    const url = roadUrlFromEvent(row);
    if (url) return url;
  }
  if (!event.vehicleId) return null;
  const before = (cfg.videoRetrievalWindowBeforeSeconds || 30) * 1000 + 60_000;
  const after = (cfg.videoRetrievalWindowAfterSeconds || 30) * 1000 + 120_000;
  const media = new URLSearchParams({ vehicleIds: event.vehicleId, startTime: iso(at - before), endTime: iso(at + after) });
  media.append('mediaTypes', 'videoHighRes');
  media.append('inputs', 'dashcamRoadFacing');
  const json = await getJson(fetchImpl, `${base}/cameras/media?${media}`, cfg.apiKey);
  return roadUrlFromMedia((json.data && json.data.media) || json.media || []);
}

async function download(fetchImpl, address, file, maxBytes) {
  const res = await fetchImpl(address, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`the clip download answered HTTP ${res.status}`);
  if (Number(res.headers.get('content-length')) > maxBytes) throw new Error('the clip is larger than the limit');
  const part = `${file}.part`;
  let bytes = 0;
  const counter = async function* count(source) {
    for await (const chunk of source) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error('the clip is larger than the limit');
      yield chunk;
    }
  };
  try {
    await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(part, { mode: 0o600 }));
    if (!bytes) throw new Error('the clip was empty');
    await fs.promises.rename(part, file);
  } catch (err) {
    await fs.promises.rm(part, { force: true });
    throw err;
  }
  return bytes;
}

/**
 * The clips the screens may play, keyed by the event's screen key.
 * `ensure(event, key)` starts (or waits for, with `wait`) a look that is due;
 * `stateOf(key)` is `ready` (with `file`), `pending` or `none`.
 */
function createClipStore({
  dir = path.join(os.tmpdir(), 'wenze-race-safety'), keep = KEEP, fetchImpl = fetch,
  getConfig = () => require('../../database/samsaraSettings').getSamsaraConfig(), now = Date.now, log = console,
} = {}) {
  const states = new Map();
  let prepared = null;

  const prepare = () => {
    if (!prepared) {
      prepared = (async () => {
        await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
        // Only this store's own files: a previous run's clips are not ours to serve.
        for (const name of await fs.promises.readdir(dir)) {
          if (/^clip-[a-f0-9]+\.mp4(\.part)?$/.test(name)) await fs.promises.rm(path.join(dir, name), { force: true });
        }
      })().catch((err) => { prepared = null; throw err; });
    }
    return prepared;
  };

  async function prune() {
    const ready = [...states.entries()].filter(([, s]) => s.status === 'ready').sort((a, b) => a[1].readyAt - b[1].readyAt);
    for (const [key, state] of ready.slice(0, Math.max(0, ready.length - keep))) {
      states.set(key, { status: 'none', checkedAt: now(), reason: 'replaced by newer clips' });
      await fs.promises.rm(state.file, { force: true }).catch(() => {});
    }
  }

  async function look(event, key) {
    const state = states.get(key) || { status: 'pending', tries: 0 };
    state.tries = (state.tries || 0) + 1;
    state.checkedAt = now();
    states.set(key, state);
    try {
      const cfg = await getConfig();
      if (!cfg || cfg.enabled === false || !cfg.apiKey) throw new Error('Samsara is not connected');
      const address = await findRoadClipUrl(event, cfg, fetchImpl);
      if (!address) {
        if (now() - Date.parse(event.occurredAt) > GIVE_UP_MS) states.set(key, { status: 'none', checkedAt: now(), reason: 'no road clip' });
        return states.get(key);
      }
      if (!isTrustedClipUrl(address)) {
        let host = 'an unreadable address';
        try { host = new URL(address).hostname; } catch { /* keep the generic words */ }
        log.warn(`[GROSS-RACE] safety clip refused: not a Samsara host (${host})`);
        states.set(key, { status: 'none', checkedAt: now(), reason: 'untrusted host' });
        return states.get(key);
      }
      await prepare();
      const file = path.join(dir, `clip-${key}.mp4`);
      const maxBytes = Math.max(1, Number(cfg.maxVideoMegabytes) || 25) * 1024 * 1024;
      const bytes = await download(fetchImpl, address, file, maxBytes);
      states.set(key, { status: 'ready', file, bytes, readyAt: now(), checkedAt: now() });
      await prune();
    } catch (err) {
      log.warn(`[GROSS-RACE] safety clip not ready yet: ${err.message}`);
      if (now() - Date.parse(event.occurredAt) > GIVE_UP_MS) states.set(key, { status: 'none', checkedAt: now(), reason: 'lookup failed' });
    }
    return states.get(key);
  }

  const running = new Map();
  function ensure(event, key, { wait = false } = {}) {
    if (states.size > 300) {
      // Forget the oldest finished looks; a clip on disk is pruned by prune().
      for (const [old, s] of states) if (states.size > 200 && s.status !== 'ready' && !running.has(old)) states.delete(old);
    }
    const state = states.get(key);
    const due = !state || (state.status === 'pending' && now() - state.checkedAt >= RETRY_MS);
    if (due && !running.has(key)) {
      running.set(key, look(event, key).finally(() => running.delete(key)));
    }
    if (wait && running.has(key)) return running.get(key);
    return Promise.resolve(states.get(key) || { status: 'pending' });
  }

  return { ensure, stateOf: (key) => states.get(key) || { status: 'pending' } };
}

module.exports = {
  createClipStore, findRoadClipUrl, roadUrlFromEvent, roadUrlFromMedia, isTrustedClipUrl, RETRY_MS, GIVE_UP_MS,
};
