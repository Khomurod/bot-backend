/**
 * Which Samsara safety event a race screen shows next, and for how long
 * (docs/architecture/gross-race-safety-events.md). Pure, apart from the tab's
 * own storage, which may be missing or refuse a write.
 *
 * - Each event is shown ONCE per tab, oldest first; what was shown is kept in
 *   sessionStorage, so the board's own reload after a deploy does not play
 *   them again.
 * - The show: the map flies to the place (MAP_MS), then the road clip beside
 *   the facts (SHOW_MS), then it slides away (LEAVE_MS). An event without a
 *   position skips the map.
 */
export const MAP_MS = 4_500;
export const SHOW_MS = 30_000;
export const LEAVE_MS = 800;
export const SHOWN_KEY = "grossRace.safetyShown";
const MAX_REMEMBERED = 100;
const KEY = /^[A-Za-z0-9_-]{20,64}$/;

/** The secret link's key from the page address (`?screen=…`), or null. */
export function screenKeyFrom(search) {
  try {
    const key = new URLSearchParams(search || "").get("screen");
    return key && KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** The first event this tab has not shown yet, or null. */
export function nextEvent(events, shown) {
  for (const event of events || []) {
    if (event && event.key && event.video && !shown.has(event.key)) return event;
  }
  return null;
}

/** The keys this tab already showed (or, under another `name`, the orders it obeyed); empty when storage fails. */
export function readShown(storage, name = SHOWN_KEY) {
  try {
    const list = JSON.parse(storage.getItem(name) || "[]");
    return new Set(Array.isArray(list) ? list.filter((k) => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

/** Remember a shown key (the last MAX_REMEMBERED). Never throws. */
export function markShown(storage, shown, key, name = SHOWN_KEY) {
  shown.add(key);
  try {
    storage.setItem(name, JSON.stringify([...shown].slice(-MAX_REMEMBERED)));
  } catch {
    // Kept in memory for this page: at worst a reload shows it once more.
  }
  return shown;
}

export function hasPlace(event) {
  return Boolean(event) && Number.isFinite(event.lat) && Number.isFinite(event.lng);
}

/** The stages of one show, from its start: { stage, stageUntil, until }. */
export function showPlan(event, now) {
  const map = hasPlace(event) ? MAP_MS : 0;
  return { stage: map ? "map" : "show", stageUntil: now + map, until: now + map + SHOW_MS };
}

/** Where a show is at `now`: "map", "show", "leaving" or "done". */
export function stageAt(plan, now) {
  if (now < plan.stageUntil) return plan.stage;
  if (now < plan.until) return "show";
  if (now < plan.until + LEAVE_MS) return "leaving";
  return "done";
}
