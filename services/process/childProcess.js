'use strict';

/**
 * Supervising a child process: the pieces index.js's leads-bot supervisor and
 * the Recruiter Assistant's (services/recruiterAssistant/worker.js) share.
 *
 * Moved out of index.js unchanged when the second child arrived (December
 * 2026), so the restart backoff, the circuit breaker and the stop-then-kill
 * are one implementation, not two that drift apart.
 */

const CHILD_STOP_TIMEOUT_MS = 10_000;
const CHILD_RESTART_BASE_MS = 2_000;
const CHILD_RESTART_MAX_MS = 60_000;

// Circuit breaker: if a child crashes MAX_RAPID_CRASHES times within
// RAPID_CRASH_WINDOW_MS, stop restarting it permanently. This prevents
// config errors (e.g. bad tokens) from creating an infinite restart loop
// that eats all available memory and OOM-kills the entire instance.
const MAX_RAPID_CRASHES = 5;
const RAPID_CRASH_WINDOW_MS = 3 * 60_000; // 3 minutes

/** Exit code a child uses for "my configuration is wrong; do not restart me". */
const EXIT_CONFIG = 78;

function isCircuitBroken(timestamps, label) {
  const now = Date.now();
  // Remove old entries outside the window
  while (timestamps.length && timestamps[0] < now - RAPID_CRASH_WINDOW_MS) {
    timestamps.shift();
  }
  timestamps.push(now);
  if (timestamps.length >= MAX_RAPID_CRASHES) {
    console.error(
      `[${label}] CIRCUIT BREAKER OPEN: ${timestamps.length} crashes in ${Math.round(RAPID_CRASH_WINDOW_MS / 1000)}s. `
      + `Child will NOT be restarted. Fix the root cause and redeploy.`
    );
    return true;
  }
  return false;
}

function writeChildOutput(prefix, stream, writer) {
  if (!stream) return;
  stream.on('data', (chunk) => {
    const text = String(chunk).trimEnd();
    if (text) writer(`[${prefix}] ${text}`);
  });
}

function killWithEscalation(child, label) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceTimer);
      resolve();
    };
    const forceTimer = setTimeout(() => {
      console.warn(`[${label}] SIGTERM grace period expired; sending SIGKILL`);
      try {
        child.kill('SIGKILL');
      } catch (error) {
        console.error(`[${label}] SIGKILL failed:`, error);
      }
      finish();
    }, CHILD_STOP_TIMEOUT_MS);
    forceTimer.unref?.();

    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch (error) {
      console.error(`[${label}] SIGTERM failed:`, error);
      finish();
    }
  });
}

module.exports = {
  CHILD_STOP_TIMEOUT_MS,
  CHILD_RESTART_BASE_MS,
  CHILD_RESTART_MAX_MS,
  MAX_RAPID_CRASHES,
  RAPID_CRASH_WINDOW_MS,
  EXIT_CONFIG,
  isCircuitBroken,
  writeChildOutput,
  killWithEscalation,
};
