'use strict';

/**
 * The Recruiter Assistant worker's supervisor: starts recruiter-assistant/
 * (Python) when the settings say so, stops it when they do not, restarts it
 * with backoff when it crashes. docs/architecture/recruiter-assistant.md.
 *
 * - `reconcileRecruiterAssistant()` is the one entry point: index.js calls it
 *   at boot, the settings routes after every save. It reads the settings and
 *   makes the process match them. It never throws.
 * - The child gets a MINIMAL environment (PATH, Python's variables, the RA_*
 *   names), never the hub's process.env: it cannot see BOT_TOKEN,
 *   DATABASE_URL or any other deployment secret.
 * - Each spawn gets a new random token; the internal routes accept a request
 *   only with the token of the child that is running now (`isWorkerToken`).
 * - Exit 78 = the worker's configuration is wrong (a dead Telegram login, a
 *   refused API key): no restart until a person saves the settings again.
 * - Same backoff and circuit breaker as the leads worker
 *   (services/process/childProcess.js).
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const childProcess = require('../process/childProcess');
const settingsStore = require('../../database/recruiterAssistant/settings');
const { missingToRun } = require('../../lib/recruiterAssistant/settingsRules');

const LABEL = 'RA';
const WORKER_DIR = path.join(__dirname, '..', '..', 'recruiter-assistant');
const PASS_THROUGH_ENV = ['SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'LANG', 'LC_ALL', 'TZ'];

const state = {
  child: null,
  token: null,
  credentialsVersion: null,
  startedAt: null,
  restartTimer: null,
  restartDelayMs: childProcess.CHILD_RESTART_BASE_MS,
  crashes: [],
  circuitOpen: false,
  stopping: false,
  shuttingDown: false,
  blocked: null,
  lastHeartbeatAt: null,
  lastStatus: null,
  probe: null,
  probeToken: null,
  refreshRequestedAt: null,
};

let spawnImpl = spawn;

function isSwitchedOffByEnv() {
  return String(process.env.ENABLE_RECRUITER_ASSISTANT || '').trim() === 'false';
}

/** Tell the run ledger; best-effort, never awaited in the restart path. */
function noteState(status, detail = null) {
  try {
    // eslint-disable-next-line global-require
    require('../operations/runLedger')
      .noteHeartbeat('recruiter_assistant', { status, detail })
      .catch(() => {});
  } catch (_) { /* the ledger is an observation, never a dependency */ }
}

function childEnv(credentials, token, env = process.env) {
  const port = Number.parseInt(env.PORT || '3001', 10);
  const out = {
    PATH: env.PATH || '',
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    MALLOC_ARENA_MAX: env.MALLOC_ARENA_MAX || '2',
    RA_TG_API_ID: credentials.telegramApiId,
    RA_TG_API_HASH: credentials.telegramApiHash,
    RA_TG_SESSION: credentials.telegramSession,
    RA_ANTHROPIC_KEY: credentials.anthropicKey,
    RA_HUB_URL: `http://127.0.0.1:${port}`,
    RA_TOKEN: token,
  };
  for (const name of PASS_THROUGH_ENV) {
    if (env[name]) out[name] = env[name];
  }
  return out;
}

function isRunning() {
  return Boolean(state.child && state.child.exitCode === null);
}

function isProbing() {
  return Boolean(state.probe && state.probe.exitCode === null);
}

/** True only for the token of the child running now (the worker, or a one-shot probe). */
function isWorkerToken(provided) {
  const a = Buffer.from(String(provided || ''));
  const live = [isRunning() ? state.token : null, isProbing() ? state.probeToken : null].filter(Boolean);
  return live.some((token) => {
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

function block(reason) {
  state.blocked = reason;
  noteState('blocked', reason);
}

async function stopChild(reason) {
  if (state.restartTimer) {
    clearTimeout(state.restartTimer);
    state.restartTimer = null;
  }
  const child = state.child;
  if (!child || child.exitCode !== null) return;
  console.log(`[${LABEL}] Stopping the worker (${reason})`);
  state.stopping = true;
  try {
    await childProcess.killWithEscalation(child, LABEL);
  } finally {
    state.stopping = false;
    if (state.child === child) state.child = null;
    state.token = null;
  }
}

function scheduleRestart(reason) {
  if (state.shuttingDown || state.restartTimer || state.circuitOpen) return;
  if (childProcess.isCircuitBroken(state.crashes, LABEL)) {
    state.circuitOpen = true;
    block('the worker crashed repeatedly and will not restart until the settings are saved again');
    return;
  }
  const delay = state.restartDelayMs;
  state.restartDelayMs = Math.min(state.restartDelayMs * 2, childProcess.CHILD_RESTART_MAX_MS);
  console.warn(`[${LABEL}] Restart scheduled in ${delay}ms (${reason})`);
  state.restartTimer = setTimeout(() => {
    state.restartTimer = null;
    void reconcileRecruiterAssistant('restart');
  }, delay);
  state.restartTimer.unref?.();
}

function startChild(credentials, version) {
  const script = path.join(WORKER_DIR, 'main.py');
  if (!fs.existsSync(script)) {
    block('the worker files are missing from this deployment');
    return;
  }
  const pythonBin = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
  const token = crypto.randomBytes(32).toString('hex');
  let child;
  try {
    child = spawnImpl(pythonBin, ['-u', script], {
      cwd: WORKER_DIR,
      env: childEnv(credentials, token),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    console.error(`[${LABEL}] Failed to spawn:`, error.message);
    scheduleRestart(error.message);
    return;
  }
  state.child = child;
  state.token = token;
  state.credentialsVersion = version;
  state.startedAt = new Date();
  state.blocked = null;
  console.log(`[${LABEL}] Started PID ${child.pid}`);
  noteState('ok');
  childProcess.writeChildOutput(LABEL, child.stdout, console.log);
  childProcess.writeChildOutput(LABEL, child.stderr, console.error);

  const stableTimer = setTimeout(() => {
    if (state.child === child && child.exitCode === null) state.restartDelayMs = childProcess.CHILD_RESTART_BASE_MS;
  }, 30_000);
  stableTimer.unref?.();

  child.once('error', (error) => {
    clearTimeout(stableTimer);
    if (state.child === child) {
      state.child = null;
      state.token = null;
    }
    console.error(`[${LABEL}] Process error:`, error.message);
    noteState('error', 'the worker process failed to start');
    scheduleRestart(error.message);
  });

  child.once('exit', (code, signal) => {
    clearTimeout(stableTimer);
    if (state.child === child) {
      state.child = null;
      state.token = null;
    }
    if (state.stopping || state.shuttingDown) return;
    if (code === childProcess.EXIT_CONFIG) {
      console.error(`[${LABEL}] Exited with EX_CONFIG (78): will NOT restart until the settings are saved again.`);
      state.circuitOpen = true;
      block('the worker stopped on a configuration problem (see the owner notice); save the settings to retry');
      return;
    }
    scheduleRestart(`exit code=${code} signal=${signal || 'none'}`);
  });
}

/**
 * Make the process match the settings. `reason` 'settings' means a person just
 * saved: a worker held back by its circuit breaker or a configuration exit is
 * given a fresh chance.
 */
async function reconcileRecruiterAssistant(reason = 'change') {
  try {
    if (state.shuttingDown) return;
    if (reason === 'settings') {
      state.circuitOpen = false;
      state.crashes = [];
      state.restartDelayMs = childProcess.CHILD_RESTART_BASE_MS;
    }
    if (isSwitchedOffByEnv()) {
      await stopChild('switched off by ENABLE_RECRUITER_ASSISTANT');
      block('switched off by ENABLE_RECRUITER_ASSISTANT');
      return;
    }
    const settings = await settingsStore.getSettings({ fresh: true });
    if (settings.tableMissing) return;
    if (settings.mode === 'off') {
      await stopChild('switched off');
      block('switched off (Settings → Recruiter Assistant)');
      return;
    }
    const missing = missingToRun(settings);
    if (missing.length) {
      await stopChild('settings incomplete');
      block(`not ready: ${missing.join(' ')}`);
      return;
    }
    if (state.circuitOpen) return;
    const credentials = await settingsStore.getWorkerCredentials();
    if (!credentials) {
      await stopChild('credentials unreadable');
      block('the saved credentials cannot be opened on this server');
      return;
    }
    const version = String(settings.credentials.updatedAt || '');
    // One connection per login at a time: a probe finishing calls this again.
    if (isProbing()) return;
    if (isRunning() && version === state.credentialsVersion) return;
    if (isRunning()) await stopChild('credentials changed');
    startChild(credentials, version);
  } catch (err) {
    console.error(`[${LABEL}] Reconcile failed:`, err.code || err.message);
  }
}

/**
 * `--probe`: log in once, report who is logged in and the folders, stop. Run
 * when the login is saved and on "Refresh" while the worker is not running;
 * while it runs, the worker itself is asked (`refreshRequested`), so the login
 * is never used by two processes at once.
 * @returns {Promise<'started'|'asked'|'busy'|'no-credentials'>}
 */
async function probeTelegram() {
  if (isRunning()) {
    state.refreshRequestedAt = Date.now();
    return 'asked';
  }
  if (isProbing()) return 'busy';
  const credentials = await settingsStore.getWorkerCredentials();
  if (!credentials) return 'no-credentials';
  const token = crypto.randomBytes(32).toString('hex');
  let child;
  try {
    child = spawnImpl(process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-u', path.join(WORKER_DIR, 'main.py'), '--probe'],
      { cwd: WORKER_DIR, env: childEnv(credentials, token), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch (error) {
    console.error(`[${LABEL}] Probe failed to spawn:`, error.message);
    return 'busy';
  }
  state.probe = child;
  state.probeToken = token;
  childProcess.writeChildOutput(`${LABEL} probe`, child.stdout, console.log);
  childProcess.writeChildOutput(`${LABEL} probe`, child.stderr, console.error);
  const timer = setTimeout(() => { childProcess.killWithEscalation(child, `${LABEL} probe`); }, 120_000);
  timer.unref?.();
  child.once('exit', () => {
    clearTimeout(timer);
    if (state.probe === child) {
      state.probe = null;
      state.probeToken = null;
    }
    // The worker may have been held back while the probe had the login.
    void reconcileRecruiterAssistant('probe');
  });
  child.once('error', () => { clearTimeout(timer); });
  return 'started';
}

/** The page asked for a fresh folder list and the running worker has not reported it yet. */
function refreshRequested() {
  return Boolean(state.refreshRequestedAt);
}

/** The worker (or a probe) reported the folders: any refresh request is answered. */
function noteTelegramInfo() {
  state.refreshRequestedAt = null;
}

/** The worker said it is alive (POST /heartbeat). Only plain fields are kept. */
function noteWorkerHeartbeat(status = {}) {
  state.lastHeartbeatAt = new Date();
  const pick = {};
  for (const key of ['mode', 'paused', 'open', 'watchedChats', 'scanChats', 'pendingChats', 'spentTodayUsd', 'lastEventAt', 'connected']) {
    const v = status[key];
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) pick[key] = typeof v === 'string' ? v.slice(0, 40) : v;
  }
  state.lastStatus = pick;
  noteState('ok');
}

function workerStatus() {
  return {
    running: isRunning(),
    startedAt: state.startedAt,
    lastHeartbeatAt: state.lastHeartbeatAt,
    lastStatus: state.lastStatus,
    blocked: isRunning() ? null : state.blocked,
    restarting: Boolean(state.restartTimer),
    probing: isProbing(),
  };
}

async function stopRecruiterAssistant() {
  state.shuttingDown = true;
  await stopChild('shutdown');
}

/** Tests only. */
function _setSpawnForTests(fn) {
  spawnImpl = fn || spawn;
}
function _resetForTests() {
  if (state.restartTimer) clearTimeout(state.restartTimer);
  Object.assign(state, {
    child: null, token: null, credentialsVersion: null, startedAt: null, restartTimer: null,
    restartDelayMs: childProcess.CHILD_RESTART_BASE_MS, crashes: [], circuitOpen: false,
    stopping: false, shuttingDown: false, blocked: null, lastHeartbeatAt: null, lastStatus: null,
    probe: null, probeToken: null, refreshRequestedAt: null,
  });
}

module.exports = {
  reconcileRecruiterAssistant,
  stopRecruiterAssistant,
  isWorkerToken,
  probeTelegram,
  refreshRequested,
  noteTelegramInfo,
  noteWorkerHeartbeat,
  workerStatus,
  childEnv,
  _setSpawnForTests,
  _resetForTests,
};
