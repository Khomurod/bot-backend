/**
 * Which Samsara event a race screen shows next, once per tab, and the stages
 * of one show: the map, the clip, the way out.
 */
import { describe, expect, test } from "vitest";
import {
  LEAVE_MS, MAP_MS, SHOW_MS, SHOWN_KEY, markShown, nextEvent, readShown, screenKeyFrom, showPlan, stageAt,
} from "./safetyQueue";

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}
const KEY = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";

describe("safetyQueue", () => {
  test("the screen key comes from ?screen= and must look like one", () => {
    expect(screenKeyFrom(`?screen=${KEY}`)).toBe(KEY);
    expect(screenKeyFrom(`?celebrate&screen=${KEY}`)).toBe(KEY);
    expect(screenKeyFrom("?screen=short")).toBe(null);
    expect(screenKeyFrom("?screen=<script>alert(1)</script>xxxxxxxxxxxxx")).toBe(null);
    expect(screenKeyFrom("")).toBe(null);
  });

  test("the first event not shown yet, and only one with a video", () => {
    const events = [{ key: "a", video: "/v/a" }, { key: "b", video: null }, { key: "c", video: "/v/c" }];
    expect(nextEvent(events, new Set())).toEqual(events[0]);
    expect(nextEvent(events, new Set(["a"]))).toEqual(events[2]);
    expect(nextEvent(events, new Set(["a", "c"]))).toBe(null);
    expect(nextEvent(null, new Set())).toBe(null);
  });

  test("what was shown is remembered in the tab, and a broken storage changes nothing", () => {
    const storage = memoryStorage();
    markShown(storage, readShown(storage), "a");
    expect([...readShown(storage)]).toEqual(["a"]);
    storage.setItem(SHOWN_KEY, "not json");
    expect(readShown(storage).size).toBe(0);
    const refusing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(markShown(refusing, readShown(refusing), "b").has("b")).toBe(true);
  });

  test("a show: the map, the clip for thirty seconds, then the way out; no map without a position", () => {
    const T = 1_000_000;
    const plan = showPlan({ lat: 35.2, lng: -101.7 }, T);
    expect(stageAt(plan, T)).toBe("map");
    expect(stageAt(plan, T + MAP_MS)).toBe("show");
    expect(stageAt(plan, T + MAP_MS + SHOW_MS - 1)).toBe("show");
    expect(stageAt(plan, T + MAP_MS + SHOW_MS)).toBe("leaving");
    expect(stageAt(plan, T + MAP_MS + SHOW_MS + LEAVE_MS)).toBe("done");
    const noPlace = showPlan({ lat: null, lng: null }, T);
    expect(stageAt(noPlace, T)).toBe("show");
    expect(noPlace.until).toBe(T + SHOW_MS);
  });
});
