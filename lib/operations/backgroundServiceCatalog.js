'use strict';

/**
 * Every background worker whose silence would matter, in one list. PURE.
 *
 * WHY A LIST AT ALL. Self-healing used to watch THREE things — recruiter
 * logins, AI providers and the notification queue — while twenty-five workers
 * ran unobserved beside them. A worker cannot be missed unless something knows
 * it should be there, and no amount of reading tables supplies that: a pass
 * that finds nothing writes nothing, so "never armed" and "nothing to do" are
 * the same empty result. This list is the expectation those results are
 * compared against.
 *
 * `expectedIntervalSeconds` is what makes staleness decidable. For a worker
 * whose cadence is configurable (the Dispatcher Board read) it is the
 * SLOWEST reasonable setting, because calling a correctly-configured slow
 * worker "stopped" is the way this stops being read.
 *
 * `configurable: true` marks a worker that legitimately does nothing until an
 * operator supplies something — a Telegram destination, an API key, a
 * recruiter's login. Those report `blocked` with the missing thing named, never
 * `failed`, because painting an unconfigured feature red is how a real outage
 * gets lost among things that were never switched on.
 *
 * `critical: true` is the set self-healing announces about. The rest are
 * recorded and visible on /api/health but do not raise anything by themselves —
 * a birthday greeting that missed a tick is not an operational incident.
 */

const CATALOG = Object.freeze([
  // ── the integrations the fleet depends on ──────────────────────────────────
  { key: 'samsara_safety_pipeline', label: 'Samsara safety events reaching Wenze', group: 'integration', expectedIntervalSeconds: 3600, critical: true },
  { key: 'recruiter_logins', label: "recruiters' RingCentral logins", group: 'integration', expectedIntervalSeconds: 86400 * 2, critical: true, configurable: true },
  { key: 'ai_providers', label: 'the AI providers', group: 'integration', expectedIntervalSeconds: 86400 * 2, critical: true, configurable: true },
  { key: 'telegram_delivery', label: 'sending messages through Telegram', group: 'integration', expectedIntervalSeconds: 3600, critical: true },
  // Not a worker that can stop — an OUTCOME that can fail while every worker
  // runs on time. The managers went a week without a single home-time notice
  // while the outbox retried faithfully and /api/health said all was well.
  { key: 'home_time_manager_notices', label: 'home-time notices reaching the managers', group: 'integration', expectedIntervalSeconds: 3600, critical: true },
  { key: 'retention_chat_signals', label: 'hearing what drivers say', group: 'integration', expectedIntervalSeconds: 3600, critical: false, configurable: true },
  // Classifies the driver messages capture records. Configurable: it does
  // nothing while capture is switched off.
  { key: 'chat_annotation', label: 'understanding what drivers write', group: 'engine', expectedIntervalSeconds: 1800, critical: false, configurable: true },
  { key: 'recruiting_after_hours', label: 'answering candidates after hours', group: 'integration', expectedIntervalSeconds: 3600, critical: false, configurable: true },
  { key: 'leads_bot', label: 'the leads bot', group: 'integration', expectedIntervalSeconds: 3600, critical: false, configurable: true },
  // The owner's Telegram account with third-party recruiters: a CHILD PROCESS
  // like the leads bot; its supervisor notes start/stop/blocked and the worker
  // itself reports every five minutes. Configurable: `blocked` while off in
  // Settings → Recruiter Assistant (docs/architecture/recruiter-assistant.md).
  { key: 'recruiter_assistant', label: 'the Recruiter Assistant', group: 'integration', expectedIntervalSeconds: 900, critical: false, configurable: true },
  // What dispatch says each driver is doing TODAY. Configurable because it
  // reads an external spreadsheet nobody has to connect; critical because
  // once it IS connected, Home Time's home-in/home-out is read from a snapshot
  // this worker is the only writer of, and a stale snapshot looks exactly like
  // a fresh one.
  { key: 'dispatch_board_poll', label: 'the Dispatcher Board feed', group: 'integration', expectedIntervalSeconds: 3600, critical: true, configurable: true },

  // Reads Safety's replies in the recruiting group and posts each decision in
  // the approvals topic. Rides an event wake and a fifteen-minute idle sweep;
  // configurable because nothing runs until Safety Approvals is switched on.
  { key: 'safety_approvals', label: 'posting Safety\'s hire decisions', group: 'engine', expectedIntervalSeconds: 1800, critical: false, configurable: true },
  // Reads candidate conversations in the recruiting group's General topic and
  // proposes Bitrix deal stages there. Same wake shape; configurable because
  // nothing runs until its own switch under Safety Approvals is on.
  { key: 'hiring_stage_proposals', label: 'proposing Bitrix stages for candidates', group: 'engine', expectedIntervalSeconds: 1800, critical: false, configurable: true },
  // Truck photos at a hand-over or return → a PDF to one person. A report runs
  // when somebody writes `outbound` / `inbound`; the hourly pass on the
  // scheduler's retention tick closes a claim a stopped process left behind and
  // keeps the entry fresh between hand-overs. Configurable: `blocked` while
  // switched off in Settings → Truck Photos.
  { key: 'truck_photo_reports', label: 'truck photo PDFs at hand-over and return', group: 'engine', expectedIntervalSeconds: 3600, critical: false, configurable: true },

  // ── the queues ─────────────────────────────────────────────────────────────
  // TWO ENTRIES, ONE SUBJECT, AND THEY ANSWER DIFFERENT QUESTIONS. The drain
  // is a worker: did the timer fire. The queue is an integration: has
  // anything GIVEN UP undelivered — the failure that silences every other
  // feature's alarm. A single key would have made one of the two invisible,
  // and `notifications` keeps its name because `system_health_states` in
  // production already holds its announcement history under it.
  { key: 'notification_drain', label: 'the notification queue drain', group: 'queue', expectedIntervalSeconds: 1800, critical: true },
  { key: 'notifications', label: 'the notification queue', group: 'integration', expectedIntervalSeconds: 1800, critical: true },
  // NOT A WORKER. The one piece of configuration without which every feature in
  // this application runs, finds real things, and says nothing — which is the
  // silence the whole project started from. It sits in the roster so that
  // "nobody has told Wenze where to send anything" appears in the same list an
  // operator reads for everything else, rather than only on a settings page
  // they have no reason to open.
  { key: 'notification_destination', label: 'where Wenze sends its alerts', group: 'integration', expectedIntervalSeconds: 1800, critical: true, configurable: true },
  { key: 'facebook_webhooks', label: 'Facebook lead processing', group: 'queue', expectedIntervalSeconds: 3600, critical: true, configurable: true },
  { key: 'home_time_reminders', label: 'Home Time reminders and staff alerts', group: 'queue', expectedIntervalSeconds: 300, critical: true },

  // ── the operational engines ────────────────────────────────────────────────
  { key: 'consistency_sweep', label: 'the consistency sweep', group: 'engine', expectedIntervalSeconds: 900, critical: true },
  { key: 'self_healing', label: 'the self-healing watch', group: 'engine', expectedIntervalSeconds: 1800, critical: true },
  { key: 'learning_pass', label: 'learning from corrections', group: 'engine', expectedIntervalSeconds: 43200, critical: false },
  // Rides the scheduler's hourly tick. Critical because the source track record
  // — and the reliability floor built on it — is empty until this runs.
  { key: 'decision_verification', label: 'grading what was decided', group: 'engine', expectedIntervalSeconds: 3600, critical: true },
  // NOT critical, deliberately. It reports disagreements for a person to
  // settle; it corrects nothing and nothing downstream waits on it, so a pass
  // that stops is worth a line on the Operations screen and not an alarm.
  { key: 'contradiction_pass', label: 'features disagreeing about one driver', group: 'engine', expectedIntervalSeconds: 900, critical: false },
  // Asking the owner about what Wenze could fix but has not been told it may.
  // NOT critical: the findings are all still on Needs Attention whether or not
  // anybody is asked, so a stopped ask pass is a channel gone quiet rather than
  // work going undone — and saying it is critical would put the fleet's health
  // light on red for a feature the owner may deliberately switch off.
  { key: 'control_ask_pass', label: 'asking the owner about open findings', group: 'engine', expectedIntervalSeconds: 900, critical: false, configurable: true },
  { key: 'control_daily_digest', label: 'the daily summary in the notification group', group: 'engine', expectedIntervalSeconds: 900, critical: false, configurable: true },
  { key: 'load_lifecycle', label: 'the load lifecycle watch', group: 'engine', expectedIntervalSeconds: 600, critical: true },
  { key: 'safety_coach', label: 'the safety coach', group: 'engine', expectedIntervalSeconds: 21600, critical: true },
  { key: 'retention_watch', label: 'driver retention', group: 'engine', expectedIntervalSeconds: 14400, critical: true },
  { key: 'return_to_road', label: 'Home Time return-to-road detection', group: 'engine', expectedIntervalSeconds: 720, critical: true },
  // Bitrix pipeline 33's violation stages → the accounting group. Every thirty
  // minutes (the safety net under the robot's webhook); configurable because
  // nothing runs until a person switches it on and saves a group.
  { key: 'home_time_violation_alerts', label: 'home-time violation alerts to accounting', group: 'engine', expectedIntervalSeconds: 1800, critical: false, configurable: true },
  // Bitrix hiring stages → Meta's Conversions API for CRM (Qualified / Converted
  // / Lost per Facebook lead). Configurable: `blocked` until the dataset id and
  // token are saved in Settings → Facebook ↔ Bitrix, or while it is switched off.
  { key: 'meta_crm_stage_sync', label: 'hiring stages reported to Facebook', group: 'engine', expectedIntervalSeconds: 900, critical: false, configurable: true },
  // The Dispatcher Board (the source of truth) against Bitrix24's drivers,
  // trucks and stages; each difference asked about one at a time. Configurable:
  // `blocked` until switched on in Settings → Dispatcher Board. Not critical —
  // it asks a person to fix Bitrix and nothing downstream waits on it.
  { key: 'board_bitrix_check', label: 'the Dispatcher Board ↔ Bitrix check', group: 'engine', expectedIntervalSeconds: 1800, critical: false, configurable: true },
  // Reads the Dispatcher Board for the other half of the same question: when a
  // driver GOES home. Slower than the return watch because it costs one query
  // over a snapshot somebody else's poller already fetched.
  { key: 'home_time_board_presence', label: 'Home Time home-in/home-out from the dispatcher board', group: 'engine', expectedIntervalSeconds: 1800, critical: true },
  // Datatruck's driver list and week of loads, read once a day into memory for
  // the sweep's Board ↔ Wenze ↔ Datatruck check (services/fleetCrossCheck/daily.js).
  // Two days, the age at which the check stops trusting the read. Configurable:
  // `blocked` while Datatruck has no token. Not critical — it only asks.
  { key: 'fleet_crosscheck_datatruck_read', label: "Datatruck's daily read for the board ↔ Wenze ↔ Datatruck check", group: 'engine', expectedIntervalSeconds: 86400 * 2, critical: false, configurable: true },
  { key: 'duplicate_unit_scan', label: 'the duplicate-unit scan', group: 'engine', expectedIntervalSeconds: 900, critical: true },
  { key: 'recruiter_call_sync', label: 'recruiter call history', group: 'engine', expectedIntervalSeconds: 3600, critical: false, configurable: true },
  { key: 'ai_policy_watcher', label: "the AI providers' terms watcher", group: 'engine', expectedIntervalSeconds: 86400 * 5, critical: false, configurable: true },
  { key: 'ai_model_maintenance', label: 'AI model maintenance', group: 'engine', expectedIntervalSeconds: 86400 * 2, critical: false, configurable: true },
  // THE ONLY DEFENCE AGAINST UNBOUNDED GROWTH, and for the life of the feature
  // it was unobservable: its failures reached `console.error` and nothing else,
  // so every prune could fail for months with nothing on /api/health to say so.
  // Two hours rather than one: the tick is hourly and a prune called stale at
  // sixty-one minutes would flicker red for a scheduler running perfectly.
  { key: 'data_retention', label: 'pruning the tables that grow', group: 'engine', expectedIntervalSeconds: 7200, critical: false },

  // ── the routine work ───────────────────────────────────────────────────────
  { key: 'scheduler', label: 'scheduled messages', group: 'routine', expectedIntervalSeconds: 300, critical: true },
  // Asks Telegram about every configured destination so a group that moved to
  // a new id is followed before a send has to fail on it.
  { key: 'telegram_destination_probe', label: 'checking that every Telegram destination still exists', group: 'routine', expectedIntervalSeconds: 6 * 3600, critical: false },
  { key: 'group_status_ai', label: 'driver-group status classification', group: 'routine', expectedIntervalSeconds: 3600, critical: false },
  { key: 'road_bonus_notifier', label: 'road bonus announcements', group: 'routine', expectedIntervalSeconds: 3600, critical: false },
  { key: 'mileage_bonus', label: 'the weekly mileage bonus', group: 'routine', expectedIntervalSeconds: 86400 * 9, critical: false },
]);

const BY_KEY = new Map(CATALOG.map((e) => [e.key, e]));

function getServiceEntry(key) {
  return BY_KEY.get(String(key || '')) || null;
}

function listCriticalServices() {
  return CATALOG.filter((e) => e.critical);
}

/** A label an operator recognises, falling back to the key rather than nothing. */
function serviceLabel(key) {
  return getServiceEntry(key)?.label || String(key || 'unknown');
}

module.exports = { CATALOG, getServiceEntry, listCriticalServices, serviceLabel };
