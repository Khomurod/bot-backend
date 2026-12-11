/**
 * Samsara safety events on the Gross Grand Prix screens.
 * docs/architecture/gross-race-safety-events.md.
 *
 * The boards are public pages; these routes are not. A driver's video, name
 * and position go only to:
 *
 * GET /api/gross-race/safety — a screen opened with the secret link
 *   (`/dispatch?screen=KEY`), which sends the key in `X-Screen-Key`. Without
 *   the right key: 404, the same answer as for a route that does not exist.
 *   The events of the last half hour whose road clip is ready, and the map
 *   tiles to draw them on.
 * GET /api/gross-race/safety/clip/:key?t= — one clip, with the token the
 *   answer above (or the example page's) put on its address. Byte ranges, never
 *   cached.
 * GET /api/gross-race/safety/latest — the newest event of all, for the example
 *   page /dispatch/examplesam. PUBLIC since 11 December 2026: the owner sends
 *   that link to anyone to show what the screens will do, knowing it shows the
 *   newest real event (driver, truck, place, road video). One answer is held
 *   30 seconds however many open it.
 * POST /api/gross-race/safety/replay, GET /api/gross-race/safety/screens — the
 *   Display page (full admin): put the newest shown event with a road clip to
 *   every keyed screen once more, and when each board last asked.
 * GET|PUT /api/gross-race/safety/settings, POST /api/gross-race/safety/screen-link
 *   — Settings → Gross Grand Prix; signed in, full admin access. The link's key
 *   is shown to a full administrator so the screens can be set up; it is never
 *   logged.
 */
const express = require('express');
const screenKey = require('../../services/grossRace/screenKey');
const { COMMON, behaviorLabel, normaliseHidden } = require('../../services/grossRace/safetyLabels');

const passThrough = (_req, _res, next) => next();
const NOT_FOUND = { error: 'Not found' };
// The shape of a link's key (screenKey.js): anything else is answered 404 without reading the database.
const KEY_SHAPE = /^[A-Za-z0-9_-]{20,64}$/;

function createGrossRaceSafetyRoutes({
  feed, db = require('../../database/grossRaceSafety'), keys = screenKey, authMiddleware = passThrough, env = process.env,
}) {
  const router = express.Router();
  const who = (req) => (req.admin && req.admin.username) || null;

  router.get('/api/gross-race/safety', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const key = req.get('x-screen-key');
    if (!key || !KEY_SHAPE.test(key)) return res.status(404).json(NOT_FOUND);
    try {
      if (!(await feed.screenAllowed(key))) return res.status(404).json(NOT_FOUND);
      feed.noteScreen(req.query.view);
      return res.json(await feed.screenEvents());
    } catch (err) {
      console.error('[GROSS-RACE] safety events failed:', err.message);
      return res.status(500).json({ error: 'Failed to load the safety events' });
    }
  });

  router.get('/api/gross-race/safety/clip/:key', (req, res) => {
    const file = feed.clipFile(req.params.key, req.query.t);
    if (!file) return res.status(404).json(NOT_FOUND);
    return res.sendFile(file, { headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' } }, (err) => {
      if (err && !res.headersSent) res.status(404).json(NOT_FOUND);
    });
  });

  router.get('/api/gross-race/safety/latest', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      return res.json(await feed.latestEvent());
    } catch (err) {
      console.error('[GROSS-RACE] the latest safety event failed:', err.message);
      return res.status(500).json({ error: 'Failed to load the latest safety event' });
    }
  });

  const REPLAY_REFUSED = {
    off: [409, 'Samsara events on the screens are switched off (Settings → Gross Grand Prix).'],
    not_ready: [409, 'The database update for this feature has not run yet.'],
    none: [404, 'No Samsara event of the kinds the screens show has been recorded yet.'],
    no_video: [404, 'The latest events have no road video yet. Try again in a few minutes.'],
  };

  router.post('/api/gross-race/safety/replay', authMiddleware, async (req, res) => {
    try {
      const { replay, reason } = await feed.replayLatest();
      if (!replay) {
        const [status, error] = REPLAY_REFUSED[reason] || [500, 'Could not show the event'];
        return res.status(status).json({ error, reason, screens: feed.screensSeen() });
      }
      console.log(`[GROSS-RACE] latest safety event put on the screens again by ${who(req) || 'an admin'}`);
      return res.json({ replay, screens: feed.screensSeen() });
    } catch (err) {
      console.error('[GROSS-RACE] showing the latest safety event again failed:', err.message);
      return res.status(500).json({ error: 'Could not show the event' });
    }
  });

  router.get('/api/gross-race/safety/screens', authMiddleware, (req, res) => {
    res.set('Cache-Control', 'no-store');
    return res.json({ screens: feed.screensSeen() });
  });

  async function settingsView() {
    const settings = await db.getSafetySettings();
    if (!settings) return { ready: false };
    const counts = await db.behaviorCounts({ days: 30 });
    const known = [...new Set([...counts.map((c) => c.behavior), ...COMMON, ...settings.hiddenBehaviors])];
    const countOf = (b) => (counts.find((c) => c.behavior === b) || { count: 0 }).count;
    const key = settings.screenKeyHash ? keys.openScreenKey(settings, env) : null;
    return {
      ready: true,
      enabled: settings.enabled,
      hiddenBehaviors: settings.hiddenBehaviors,
      behaviors: known.map((b) => ({ behavior: b, label: behaviorLabel(b), last30Days: countOf(b) })),
      link: {
        exists: Boolean(settings.screenKeyHash),
        // A link made under another INTEGRATION_SECRET_KEY still works on the screens; it just cannot be shown again.
        key,
        createdAt: settings.screenKeyCreatedAt || null,
        canCreate: keys.canStoreKey(env),
      },
    };
  }

  router.get('/api/gross-race/safety/settings', authMiddleware, async (req, res) => {
    try {
      return res.json(await settingsView());
    } catch (err) {
      console.error('[GROSS-RACE] reading the safety settings failed:', err.message);
      return res.status(500).json({ error: 'Failed to read the settings' });
    }
  });

  router.put('/api/gross-race/safety/settings', authMiddleware, express.json(), async (req, res) => {
    const body = req.body || {};
    if (typeof body.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' });
    let hiddenBehaviors;
    try {
      hiddenBehaviors = normaliseHidden(body.hiddenBehaviors);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    try {
      await db.saveSafetySettings({ enabled: body.enabled, hiddenBehaviors }, { by: who(req) });
      feed.invalidateSettings();
      console.log(`[GROSS-RACE] safety screen settings saved by ${who(req) || 'an admin'}`);
      return res.json(await settingsView());
    } catch (err) {
      console.error('[GROSS-RACE] saving the safety settings failed:', err.message);
      return res.status(500).json({ error: 'Failed to save the settings' });
    }
  });

  router.post('/api/gross-race/safety/screen-link', authMiddleware, async (req, res) => {
    let made;
    try {
      made = keys.newScreenKey(env);
    } catch (err) {
      if (err.code === 'NO_KEY_MATERIAL') {
        return res.status(409).json({ error: 'The server has no INTEGRATION_SECRET_KEY, so a screen link cannot be stored.' });
      }
      console.error('[GROSS-RACE] making the screen link failed:', err.message);
      return res.status(500).json({ error: 'Failed to make the screen link' });
    }
    try {
      await db.saveScreenKey(made, { by: who(req) });
      feed.invalidateSettings();
      console.log(`[GROSS-RACE] safety screen link replaced by ${who(req) || 'an admin'}`);
      return res.json(await settingsView());
    } catch (err) {
      console.error('[GROSS-RACE] saving the screen link failed:', err.message);
      return res.status(500).json({ error: 'Failed to save the screen link' });
    }
  });

  return router;
}

module.exports = { createGrossRaceSafetyRoutes };
