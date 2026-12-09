/**
 * Samsara events on a race screen: asked for only with the secret link, each
 * shown once per tab with the chime, never over something that holds the
 * screen; the example page replays the newest event, and says when it cannot.
 */
import { describe, expect, test, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import useSafetyEvents, { EXAMPLE_GAP_MS } from "./useSafetyEvents";
import { LEAVE_MS, MAP_MS, SHOW_MS } from "./safetyQueue";

const T = 50_000_000;
const KEY = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const EVENT = { key: "e1", label: "Harsh braking", video: "/api/gross-race/safety/clip/e1?t=x", lat: 35.2, lng: -101.7 };
const MAP = { tileUrl: "https://tiles.test/{z}/{x}/{y}.png", attribution: "test" };
const END = MAP_MS + SHOW_MS + LEAVE_MS;

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}
function fakeApi(events = [EVENT]) {
  return {
    getRaceSafety: vi.fn().mockResolvedValue({ enabled: true, events, map: MAP }),
    getLatestSafetyEvent: vi.fn().mockResolvedValue({ event: EVENT, videoStatus: "ready", map: MAP }),
  };
}

describe("useSafetyEvents", () => {
  test("a screen without the link never asks, and shows nothing", () => {
    const api = fakeApi();
    const { result } = renderHook(() => useSafetyEvents({ api, storage: memoryStorage(), chime: vi.fn() }));
    act(() => { result.current.tick(T); });
    expect(api.getRaceSafety).not.toHaveBeenCalled();
    expect(result.current.show).toBe(null);
  });

  test("with the link: the map, the clip, the way out, with the chime; then never again in this tab", async () => {
    const api = fakeApi();
    const chime = vi.fn().mockResolvedValue(true);
    const storage = memoryStorage();
    const { result } = renderHook(() => useSafetyEvents({ screenKey: KEY, api, storage, chime }));
    await waitFor(() => expect(api.getRaceSafety).toHaveBeenCalledWith(KEY, ""));
    act(() => { result.current.tick(T); });
    expect(result.current.show).toMatchObject({ event: EVENT, map: MAP, stage: "map" });
    expect(result.current.active.current).toBe(true);
    await waitFor(() => expect(chime).toHaveBeenCalledTimes(1));
    act(() => { result.current.tick(T + MAP_MS); });
    expect(result.current.show.stage).toBe("show");
    act(() => { result.current.tick(T + MAP_MS + SHOW_MS); });
    expect(result.current.show.stage).toBe("leaving");
    act(() => { result.current.tick(T + END); });
    expect(result.current.show).toBe(null);
    expect(result.current.active.current).toBe(false);
    act(() => { result.current.tick(T + END + 1000); });
    expect(result.current.show).toBe(null);

    const again = renderHook(() => useSafetyEvents({ screenKey: KEY, api, storage, chime }));
    await waitFor(() => expect(api.getRaceSafety).toHaveBeenCalledTimes(2));
    act(() => { again.result.current.tick(T + END + 2000); });
    expect(again.result.current.show).toBe(null);
  });

  test("waits while the screen is busy", async () => {
    let busy = true;
    const api = fakeApi();
    const { result } = renderHook(() => useSafetyEvents({ screenKey: KEY, api, storage: memoryStorage(), chime: vi.fn(), isBusy: () => busy }));
    await waitFor(() => expect(api.getRaceSafety).toHaveBeenCalled());
    act(() => { result.current.tick(T); });
    expect(result.current.show).toBe(null);
    busy = false;
    act(() => { result.current.tick(T + 1000); });
    expect(result.current.show.event.key).toBe("e1");
  });

  test("a link that stops working shows nothing more", async () => {
    const api = fakeApi();
    api.getRaceSafety.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    const { result } = renderHook(() => useSafetyEvents({ screenKey: KEY, api, storage: memoryStorage(), chime: vi.fn() }));
    await waitFor(() => expect(api.getRaceSafety).toHaveBeenCalled());
    act(() => { result.current.tick(T); });
    expect(result.current.show).toBe(null);
  });

  test("the example replays the newest event, a gap apart", async () => {
    const api = fakeApi();
    const { result } = renderHook(() => useSafetyEvents({ example: true, api, storage: memoryStorage(), chime: vi.fn() }));
    await waitFor(() => expect(result.current.example).toEqual({ status: "ready", videoStatus: "ready" }));
    expect(api.getRaceSafety).not.toHaveBeenCalled();
    act(() => { result.current.tick(T); });
    expect(result.current.show.event.key).toBe("e1");
    act(() => { result.current.tick(T + END); });
    expect(result.current.show).toBe(null);
    act(() => { result.current.tick(T + END + EXAMPLE_GAP_MS - 1000); });
    expect(result.current.show).toBe(null);
    act(() => { result.current.tick(T + END + EXAMPLE_GAP_MS); });
    expect(result.current.show.event.key).toBe("e1");
  });

  test("the example says when it needs a sign-in, or has nothing to show", async () => {
    const signIn = fakeApi();
    signIn.getLatestSafetyEvent.mockRejectedValue(Object.assign(new Error("Unauthorized"), { status: 401 }));
    const a = renderHook(() => useSafetyEvents({ example: true, api: signIn, storage: memoryStorage(), chime: vi.fn() }));
    await waitFor(() => expect(a.result.current.example).toEqual({ status: "signin" }));

    const empty = fakeApi();
    empty.getLatestSafetyEvent.mockResolvedValue({ event: null, videoStatus: null, map: MAP });
    const b = renderHook(() => useSafetyEvents({ example: true, api: empty, storage: memoryStorage(), chime: vi.fn() }));
    await waitFor(() => expect(b.result.current.example.status).toBe("none"));
    act(() => { b.result.current.tick(T); });
    expect(b.result.current.show).toBe(null);
  });
});

describe("useSafetyEvents, shown again from the Display page", () => {
  test("an order is shown next, once, even for an event this tab already showed, marked as shown again", async () => {
    const api = fakeApi();
    const storage = memoryStorage();
    const { result } = renderHook(() => useSafetyEvents({ screenKey: KEY, view: "teams", api, storage, chime: vi.fn() }));
    await waitFor(() => expect(api.getRaceSafety).toHaveBeenCalledWith(KEY, "teams"));
    act(() => { result.current.tick(T); });
    act(() => { result.current.tick(T + END); });
    expect(result.current.show).toBe(null);

    api.getRaceSafety.mockResolvedValue({ enabled: true, events: [EVENT], replay: { id: "order-1", event: EVENT }, map: MAP });
    const again = renderHook(() => useSafetyEvents({ screenKey: KEY, view: "teams", api, storage, chime: vi.fn() }));
    await waitFor(() => expect(api.getRaceSafety).toHaveBeenCalledTimes(2));
    act(() => { again.result.current.tick(T + END + 1000); });
    expect(again.result.current.show).toMatchObject({ event: EVENT, again: true });
    act(() => { again.result.current.tick(T + 2 * END + 2000); });
    act(() => { again.result.current.tick(T + 2 * END + 3000); });
    expect(again.result.current.show).toBe(null);
  });
});
