/**
 * Samsara safety events on the Gross Grand Prix screens: the settings row
 * (migration 0125) and the reads of `driver_safety_events` the screens need.
 * docs/architecture/gross-race-safety-events.md.
 *
 * `driver_safety_events` is WRITTEN by the separate samsara-integration
 * service (before it sends any alert) and only READ here. It holds no media
 * reference on purpose (migration 0033): the clip is looked up in Samsara by
 * the event's id when a screen needs it (services/grossRace/safetyClips.js).
 */
const { query } = require('./pool');

const UNDEFINED_TABLE = '42P01';
const EVENT_COLUMNS = `samsara_event_id, vehicle_id, unit_number, driver_name, behavior, severity,
  g_force, speed_mph, posted_speed_mph, occurred_at, lat, lng`;

function mapSettings(row) {
  if (!row) return null;
  return {
    enabled: row.enabled !== false,
    hiddenBehaviors: Array.isArray(row.hidden_behaviors) ? row.hidden_behaviors : [],
    screenKeyHash: row.screen_key_hash || null,
    screenKeyEncrypted: row.screen_key_encrypted || null,
    screenKeyFingerprint: row.screen_key_fingerprint || null,
    screenKeyCreatedAt: row.screen_key_created_at || null,
    updatedAt: row.updated_at || null,
    updatedBy: row.updated_by || null,
  };
}

function mapEvent(row) {
  if (!row) return null;
  const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    samsaraEventId: String(row.samsara_event_id),
    vehicleId: row.vehicle_id || null,
    unitNumber: row.unit_number || null,
    driverName: row.driver_name || null,
    behavior: row.behavior,
    severity: row.severity || null,
    gForce: num(row.g_force),
    speedMph: num(row.speed_mph),
    postedSpeedMph: num(row.posted_speed_mph),
    occurredAt: row.occurred_at instanceof Date ? row.occurred_at.toISOString() : String(row.occurred_at),
    lat: num(row.lat),
    lng: num(row.lng),
  };
}

/** The settings row; null before migration 0125 has run. */
async function getSafetySettings() {
  try {
    const { rows } = await query('SELECT * FROM gross_race_safety_settings WHERE id = 1');
    return mapSettings(rows[0]);
  } catch (err) {
    if (err && err.code === UNDEFINED_TABLE) return null;
    throw err;
  }
}

/** Save the switch and the hidden behaviours (already validated by the caller). */
async function saveSafetySettings({ enabled, hiddenBehaviors }, { by = null } = {}) {
  const { rows } = await query(
    `INSERT INTO gross_race_safety_settings (id, enabled, hidden_behaviors, updated_at, updated_by)
     VALUES (1, $1, $2::text[], NOW(), $3)
     ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, hidden_behaviors = EXCLUDED.hidden_behaviors,
       updated_at = NOW(), updated_by = EXCLUDED.updated_by
     RETURNING *`,
    [Boolean(enabled), hiddenBehaviors, by],
  );
  return mapSettings(rows[0]);
}

/** Replace the screen link's key: the old link stops working at once. */
async function saveScreenKey({ hash, encrypted, fingerprint }, { by = null } = {}) {
  const { rows } = await query(
    `INSERT INTO gross_race_safety_settings (id, screen_key_hash, screen_key_encrypted, screen_key_fingerprint,
       screen_key_created_at, updated_at, updated_by)
     VALUES (1, $1, $2, $3, NOW(), NOW(), $4)
     ON CONFLICT (id) DO UPDATE SET screen_key_hash = EXCLUDED.screen_key_hash,
       screen_key_encrypted = EXCLUDED.screen_key_encrypted, screen_key_fingerprint = EXCLUDED.screen_key_fingerprint,
       screen_key_created_at = NOW(), updated_at = NOW(), updated_by = EXCLUDED.updated_by
     RETURNING *`,
    [hash, encrypted, fingerprint, by],
  );
  return mapSettings(rows[0]);
}

/** Events that happened in the last `minutes`, oldest first (at most `limit`, the newest). */
async function recentSafetyEvents({ minutes = 30, limit = 20 } = {}) {
  const { rows } = await query(
    `SELECT * FROM (
       SELECT ${EVENT_COLUMNS} FROM driver_safety_events
        WHERE occurred_at > NOW() - make_interval(mins => $1::int)
        ORDER BY occurred_at DESC LIMIT $2
     ) newest ORDER BY occurred_at ASC`,
    [minutes, limit],
  );
  return rows.map(mapEvent);
}

/** The newest event of all, for the example page; null when there is none. */
async function latestSafetyEvent() {
  const { rows } = await query(
    `SELECT ${EVENT_COLUMNS} FROM driver_safety_events ORDER BY occurred_at DESC LIMIT 1`,
  );
  return mapEvent(rows[0]);
}

/**
 * The newest events of the kinds the screens show (any age), newest first:
 * what the Display page's "show the latest event" picks from.
 */
async function latestShownEvents({ hidden = [], limit = 3 } = {}) {
  const { rows } = await query(
    `SELECT ${EVENT_COLUMNS} FROM driver_safety_events
      WHERE NOT (behavior = ANY($1::text[]))
      ORDER BY occurred_at DESC LIMIT $2`,
    [hidden, limit],
  );
  return rows.map(mapEvent);
}

/** How many events of each behaviour in the last `days`, for the settings page. */
async function behaviorCounts({ days = 30 } = {}) {
  const { rows } = await query(
    `SELECT behavior, COUNT(*)::int AS n FROM driver_safety_events
      WHERE occurred_at > NOW() - make_interval(days => $1::int)
      GROUP BY behavior ORDER BY n DESC`,
    [days],
  );
  return rows.map((r) => ({ behavior: r.behavior, count: r.n }));
}

module.exports = {
  getSafetySettings, saveSafetySettings, saveScreenKey, recentSafetyEvents, latestSafetyEvent, latestShownEvents,
  behaviorCounts,
};
