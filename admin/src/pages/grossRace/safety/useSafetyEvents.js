import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLatestSafetyEvent, getRaceSafety } from "../../../api/grossRaceSafety";
import useVisibleInterval from "../../../utils/useVisibleInterval";
import { tabStorage } from "../pageVersion";
import { playChime } from "../rankUp/chime";
import { markShown, nextEvent, readShown, showPlan, stageAt } from "./safetyQueue";

// Ten seconds, so the Display page's "show it again" reaches the screens quickly;
// the server answers from memory between its own 30-second reads.
const POLL_MS = 10_000;
const REPLAYED_KEY = "grossRace.safetyReplayed";
/** On the example page, the board between two showings of the same event. */
export const EXAMPLE_GAP_MS = 8_000;

const DEFAULT_API = { getRaceSafety, getLatestSafetyEvent };

/**
 * Samsara safety events on the race board (docs/architecture/
 * gross-race-safety-events.md; the owner, 9 December 2026).
 *
 * - **A screen opened with the secret link** (`screenKey`) asks every 10
 *   seconds; any other screen never asks, so nothing changes on it. Each event
 *   is shown once per tab (safetyQueue.js), with the climb chime.
 * - **"Show it again"** from the Display page arrives as `replay` ({ id,
 *   event }): shown next, once per order (its id is remembered in the tab),
 *   even if this tab showed that event before, marked "Shown again".
 * - **The example page** (`example`, /dispatch/examplesam) asks for the newest
 *   event of all (public since 11 December 2026, no sign-in), and shows it
 *   again and again, EXAMPLE_GAP_MS apart. `example.status` says when it
 *   cannot: `none` (no event yet), `error` (`signin` only if the server ever
 *   asks for a sign-in again).
 *
 * `tick(now)` runs every second: it moves the show through its stages and
 * starts the next when nothing more important holds the screen (`isBusy`: the
 * 4 PM celebration, its video, the sound test, a birthday or a climb card on
 * screen — the event waits for them). `active` is a ref, so the other
 * overlays and the reload check see a show the moment it starts.
 */
export default function useSafetyEvents({
  screenKey = null, view = "", example = false, isBusy = () => false, storage = tabStorage(), api = DEFAULT_API,
  chime = playChime,
} = {}) {
  const [show, setShow] = useState(null);
  const [exampleState, setExampleState] = useState(example ? { status: "loading" } : null);
  const active = useRef(false);
  const feed = useRef({ events: [], map: null });
  const shown = useRef(null);
  const replayed = useRef(null);
  const nextExampleAt = useRef(0);
  const busy = useRef(isBusy);
  busy.current = isBusy;
  const asks = Boolean(screenKey) || example;

  const load = useCallback(async () => {
    if (example) {
      try {
        const answer = await api.getLatestSafetyEvent();
        feed.current = { events: answer.event ? [answer.event] : [], map: answer.map || null };
        setExampleState({ status: answer.event ? "ready" : "none", videoStatus: answer.videoStatus || null });
      } catch (err) {
        const status = err && (err.status === 401 || err.status === 403) ? "signin" : "error";
        setExampleState((held) => (held && held.status === "ready" ? held : { status }));
      }
      return;
    }
    if (!screenKey) return;
    try {
      const answer = await api.getRaceSafety(screenKey, view);
      feed.current = { events: answer.events || [], map: answer.map || null, replay: answer.replay || null };
    } catch (err) {
      // A link that no longer works answers 404: show nothing. A lost connection keeps what was held.
      if (err && err.status === 404) feed.current = { events: [], map: null };
    }
  }, [example, screenKey, view, api]);

  useEffect(() => { if (asks) load(); }, [asks, load]);
  useVisibleInterval(load, POLL_MS, asks);

  const tick = useCallback((now) => {
    if (active.current) {
      if (!show) return;
      const stage = stageAt(show.plan, now);
      if (stage === "done") {
        active.current = false;
        setShow(null);
        if (example) nextExampleAt.current = now + EXAMPLE_GAP_MS;
      } else if (stage !== show.stage) {
        setShow({ ...show, stage });
      }
      return;
    }
    if (!asks || busy.current()) return;
    let event = null;
    let again = false;
    if (example) {
      if (now >= nextExampleAt.current) event = feed.current.events[0] || null;
    } else {
      if (!shown.current) shown.current = readShown(storage);
      if (!replayed.current) replayed.current = readShown(storage, REPLAYED_KEY);
      const order = feed.current.replay;
      if (order && order.id && order.event && order.event.video && !replayed.current.has(order.id)) {
        markShown(storage, replayed.current, order.id, REPLAYED_KEY);
        event = order.event;
        again = true;
      } else {
        event = nextEvent(feed.current.events, shown.current);
      }
      if (event) markShown(storage, shown.current, event.key);
    }
    if (!event) return;
    active.current = true;
    const plan = showPlan(event, now);
    setShow({ event, map: feed.current.map, plan, stage: plan.stage, again });
    Promise.resolve().then(() => chime()).catch(() => {});
  }, [show, asks, example, storage, chime]);

  return useMemo(() => ({ show, active, tick, example: exampleState }), [show, tick, exampleState]);
}
