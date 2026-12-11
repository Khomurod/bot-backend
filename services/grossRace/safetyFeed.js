/**
 * What the race screens are told about Samsara safety events.
 * docs/architecture/gross-race-safety-events.md.
 *
 * - **Only a screen opened with the secret link** asks (the routes check the
 *   key first), and only while one is open: nothing here runs on a timer. The
 *   events of the last half hour are read from `driver_safety_events` at most
 *   once every 30 seconds however many screens ask, the settings at most once
 *   a minute (sooner after a save).
 * - **An event reaches a screen only once its road clip is on this server**
 *   (safetyClips.js), and only when its behaviour is not one the owner hid.
 *   An event whose clip never comes is never shown.
 * - **The payload** is what the screen shows: what happened, when, the driver
 *   as Samsara named them, the truck, the place (a town from the coordinates,
 *   looked up once per event), the numbers Samsara gave, and the clip's
 *   address with its own token. Never Samsara's clip address, never the key.
 */
const { createClipStore } = require('./safetyClips');
const { behaviorLabel, isShown } = require('./safetyLabels');
const screenKey = require('./screenKey');

const EVENTS_TTL_MS = 30_000;
const SETTINGS_TTL_MS = 60_000;
const WINDOW_MINUTES = 30;
const PLACE_TIMEOUT_MS = 8_000;
// The Display page's "show the latest event" (December 2026): how long the
// order stands for a screen that has not asked yet, and how many of the newest
// events are tried for one whose road clip can be had.
const REPLAY_MS = 3 * 60_000;
const REPLAY_CANDIDATES = 3;
const VIEWS = new Set(['dispatchers', 'teams']);

const DEFAULT_TILES = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEFAULT_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/** The tiles Live Locations uses (MAP_TILE_URL, else OpenStreetMap); read when asked, after boot. */
function mapTiles() {
  const config = require('../../config/config');
  return { tileUrl: config.mapTileUrl || DEFAULT_TILES, attribution: config.mapTileAttribution || DEFAULT_ATTRIBUTION };
}

/** The opaque key a screen knows an event by (Samsara's id stays on the server). */
function eventKeyOf(samsaraEventId) {
  return screenKey.sha256(`safety:${samsaraEventId}`).slice(0, 24);
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => { setTimeout(resolve, ms, null).unref?.(); })]);
}

function createSafetyFeed({
  db = require('../../database/grossRaceSafety'),
  clips = createClipStore(),
  geocode = (lat, lng) => require('../geocoder').reverseGeocode(lat, lng),
  tiles = mapTiles,
  now = Date.now,
  log = console,
} = {}) {
  let settings = { value: undefined, at: 0, pending: null };
  let events = { list: [], at: 0, pending: null };
  const places = new Map();
  let replay = null;
  let latest = { value: null, at: 0, pending: null };
  const seen = { dispatchers: null, teams: null };

  function cached(holder, ttl, read, apply) {
    if (holder.value !== undefined && now() - holder.at < ttl) return Promise.resolve(holder.value);
    if (!holder.pending) {
      holder.pending = read().then((value) => { apply(value); return value; }).finally(() => { holder.pending = null; });
    }
    return holder.pending;
  }

  const getSettings = () => cached(settings, SETTINGS_TTL_MS, () => db.getSafetySettings(), (value) => {
    settings = { value, at: now(), pending: null };
  });

  function readRecent() {
    if (now() - events.at < EVENTS_TTL_MS) return Promise.resolve(events.list);
    if (!events.pending) {
      events.pending = db.recentSafetyEvents({ minutes: WINDOW_MINUTES })
        .then((list) => { events = { list, at: now(), pending: null }; return list; })
        .catch((err) => {
          events.pending = null;
          log.warn(`[GROSS-RACE] reading safety events failed: ${err.message}`);
          return events.list;
        });
    }
    return events.pending;
  }

  function placeOf(event) {
    const id = event.samsaraEventId;
    if (places.has(id)) return places.get(id);
    if (event.lat == null || event.lng == null) return Promise.resolve(null);
    const lookup = Promise.resolve().then(() => geocode(event.lat, event.lng)).catch(() => null)
      .then((place) => { places.set(id, Promise.resolve(place || null)); return place || null; });
    places.set(id, lookup);
    if (places.size > 500) places.delete(places.keys().next().value);
    return lookup;
  }

  async function toScreen(event, key, { withClip }) {
    const place = await withTimeout(placeOf(event), PLACE_TIMEOUT_MS);
    return {
      key,
      behavior: event.behavior,
      label: behaviorLabel(event.behavior),
      at: event.occurredAt,
      driver: event.driverName || null,
      truck: event.unitNumber || null,
      place: place || null,
      lat: event.lat,
      lng: event.lng,
      speedMph: event.speedMph,
      postedSpeedMph: event.postedSpeedMph,
      gForce: event.gForce,
      severity: event.severity,
      video: withClip ? `/api/gross-race/safety/clip/${key}?t=${screenKey.clipToken(key, { now: now() })}` : null,
    };
  }

  /** Whether `key` opens the screens' events (the link exists and matches). */
  async function screenAllowed(key) {
    const value = await getSettings();
    return Boolean(value) && screenKey.keyMatches(key, value);
  }

  /** The events a keyed screen may show now: shown behaviours whose clip is here, oldest first. */
  async function screenEvents() {
    const value = await getSettings();
    if (!value || !value.enabled) return { enabled: false, events: [], map: tiles() };
    const list = (await readRecent()).filter((e) => isShown(e.behavior, value.hiddenBehaviors));
    const ready = [];
    for (const event of list) {
      const key = eventKeyOf(event.samsaraEventId);
      clips.ensure(event, key).catch(() => {});
      placeOf(event);
      if (clips.stateOf(key).status === 'ready') ready.push(toScreen(event, key, { withClip: true }));
    }
    const order = replay && now() < replay.until ? { id: replay.id, event: replay.event } : null;
    return { enabled: true, events: await Promise.all(ready), replay: order, map: tiles() };
  }

  /**
   * The newest event of all, for the example page (public, by the owner's
   * decision of 11 December 2026): waits for its clip once. `videoStatus`
   * says why there is no video when there is none (`pending`: not uploaded
   * yet; `none`: Samsara has none).
   */
  async function latestEvent() {
    // Public since 11 December 2026 (the owner shares the example with anyone):
    // one answer is held for 30 seconds however many people open the page.
    if (latest.value && now() - latest.at < EVENTS_TTL_MS) return latest.value;
    if (!latest.pending) {
      latest.pending = readLatest()
        .then((value) => { latest = { value, at: now(), pending: null }; return value; })
        .finally(() => { latest.pending = null; });
    }
    return latest.pending;
  }

  async function readLatest() {
    const event = await db.latestSafetyEvent();
    if (!event) return { event: null, videoStatus: null, map: tiles() };
    const key = eventKeyOf(event.samsaraEventId);
    const state = await clips.ensure(event, key, { wait: true });
    const ready = clips.stateOf(key).status === 'ready';
    return {
      event: await toScreen(event, key, { withClip: ready }),
      videoStatus: ready ? 'ready' : (state && state.status) || 'pending',
      map: tiles(),
    };
  }

  /** The file of a clip a screen may play (a valid token, a clip on disk), or null. */
  function clipFile(key, token) {
    if (!/^[a-f0-9]{24}$/.test(String(key)) || !screenKey.clipTokenMatches(token, key, { now: now() })) return null;
    const state = clips.stateOf(key);
    return state.status === 'ready' ? state.file : null;
  }

  /**
   * The Display page's button: the newest event of the kinds the screens show
   * whose road clip can be had (the newest REPLAY_CANDIDATES tried, each clip
   * waited for once), put to every keyed screen for REPLAY_MS. A screen shows
   * it once, even if it showed that event before.
   * @returns {{ replay: object|null, reason: string|null }} reason: `off`, `not_ready`, `none`, `no_video`
   */
  async function replayLatest() {
    const value = await getSettings();
    if (!value) return { replay: null, reason: 'not_ready' };
    if (!value.enabled) return { replay: null, reason: 'off' };
    const candidates = await db.latestShownEvents({ hidden: value.hiddenBehaviors, limit: REPLAY_CANDIDATES });
    if (!candidates.length) return { replay: null, reason: 'none' };
    for (const event of candidates) {
      const key = eventKeyOf(event.samsaraEventId);
      await clips.ensure(event, key, { wait: true });
      if (clips.stateOf(key).status !== 'ready') continue;
      const id = screenKey.sha256(`replay:${key}:${now()}`).slice(0, 16);
      replay = { id, event: await toScreen(event, key, { withClip: true }), until: now() + REPLAY_MS };
      return { replay: { id, event: replay.event, until: new Date(replay.until).toISOString() }, reason: null };
    }
    return { replay: null, reason: 'no_video' };
  }

  /** A keyed screen asked (its board); the Display page says when each was last seen. */
  function noteScreen(view) {
    if (VIEWS.has(view)) seen[view] = new Date(now()).toISOString();
  }

  function screensSeen() {
    return { ...seen };
  }

  /** After a save: the next request reads the settings again. */
  function invalidateSettings() {
    settings = { value: undefined, at: 0, pending: null };
  }

  return {
    screenAllowed, screenEvents, latestEvent, replayLatest, noteScreen, screensSeen, clipFile, invalidateSettings, getSettings,
  };
}

module.exports = { createSafetyFeed, eventKeyOf, mapTiles, EVENTS_TTL_MS, SETTINGS_TTL_MS, WINDOW_MINUTES, REPLAY_MS };
