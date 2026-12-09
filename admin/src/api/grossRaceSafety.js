import { API_BASE, getHeaders, handleApiError } from "./http";

/**
 * Samsara safety events on the race screens (docs/architecture/
 * gross-race-safety-events.md). Not public, unlike the race itself: a screen
 * sends the secret link's key, the example page and Settings sign in.
 */

/**
 * The events a screen opened with the secret link may show: { enabled, events, replay, map }.
 * `view` ("dispatchers" | "teams") tells the Display page which board was last seen.
 */
export async function getRaceSafety(screenKey, view = "") {
  const res = await fetch(`${API_BASE}/gross-race/safety?view=${encodeURIComponent(view)}`, {
    cache: "no-store", headers: { "X-Screen-Key": screenKey },
  });
  if (!res.ok) { await handleApiError(res); }
  return res.json();
}

/** The newest Samsara event, for /dispatch/examplesam: { event, videoStatus, map }. Signed in. */
export async function getLatestSafetyEvent() {
  const res = await fetch(`${API_BASE}/gross-race/safety/latest`, { cache: "no-store", headers: getHeaders() });
  if (!res.ok) { await handleApiError(res); }
  return res.json();
}

/** Settings → Gross Grand Prix: the switch, the behaviours, the screen link. */
export async function getSafetyScreenSettings() {
  const res = await fetch(`${API_BASE}/gross-race/safety/settings`, { headers: getHeaders() });
  if (!res.ok) { await handleApiError(res); }
  return res.json();
}

export async function saveSafetyScreenSettings({ enabled, hiddenBehaviors }) {
  const res = await fetch(`${API_BASE}/gross-race/safety/settings`, {
    method: "PUT", headers: getHeaders(), body: JSON.stringify({ enabled, hiddenBehaviors }),
  });
  if (!res.ok) { await handleApiError(res); }
  return res.json();
}

/** A new screen link; the old one stops working on the screens at once. */
export async function createSafetyScreenLink() {
  const res = await fetch(`${API_BASE}/gross-race/safety/screen-link`, { method: "POST", headers: getHeaders() });
  if (!res.ok) { await handleApiError(res); }
  return res.json();
}

/** Display: show the newest Samsara event once more on every screen opened with the link. */
export async function replayLatestSafetyEvent() {
  const res = await fetch(`${API_BASE}/gross-race/safety/replay`, { method: "POST", headers: getHeaders() });
  if (!res.ok) { await handleApiError(res); }
  return res.json();
}

/** Display: when each board (opened with the link) last asked, { screens: { dispatchers, teams } }. */
export async function getSafetyScreens() {
  const res = await fetch(`${API_BASE}/gross-race/safety/screens`, { cache: "no-store", headers: getHeaders() });
  if (!res.ok) { await handleApiError(res); }
  return res.json();
}
