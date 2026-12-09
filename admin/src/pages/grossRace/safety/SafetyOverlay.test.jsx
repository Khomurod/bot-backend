/**
 * One Samsara event on a race screen: the map stage, then the muted road clip
 * beside the event, the driver, the truck and the facts Samsara gave.
 */
import React from "react";
import { describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import SafetyOverlay, { eventFacts } from "./SafetyOverlay";

vi.mock("./SafetyMap", () => ({
  default: ({ fly, lat, lng }) => <div data-testid={fly ? "fly-map" : "mini-map"} data-at={`${lat},${lng}`} />,
}));

const EVENT = {
  key: "e1", label: "Harsh braking", at: "2026-12-09T20:14:05.000Z", driver: "Test Driver", truck: "2417",
  place: "Amarillo, Texas", lat: 35.2, lng: -101.7, speedMph: 58.4, postedSpeedMph: 65, gForce: 0.523, severity: null,
  video: "/api/gross-race/safety/clip/e1?t=x",
};
const show = (stage, event = EVENT) => ({ event, map: { tileUrl: "t", attribution: "a" }, stage, plan: { until: 1 } });

describe("SafetyOverlay", () => {
  test("the map flies to the place first, the clip and facts wait off screen", () => {
    const { container } = render(<SafetyOverlay show={show("map")} />);
    expect(container.querySelector(".gr-safety--map")).toBeTruthy();
    expect(screen.getByTestId("fly-map").dataset.at).toBe("35.2,-101.7");
    expect(container.querySelector(".gr-safety-where").textContent).toBe("Harsh brakingNear Amarillo, Texas");
  });

  test("the clip, muted, beside the event, the driver, the truck and the facts", () => {
    const { container } = render(<SafetyOverlay show={show("show")} />);
    const video = container.querySelector("video");
    expect(video.getAttribute("src")).toBe(EVENT.video);
    expect(video.muted).toBe(true);
    expect(screen.getByRole("dialog", { name: "Samsara safety event: Harsh braking" })).toBeTruthy();
    expect(screen.getByText("Test Driver")).toBeTruthy();
    expect(screen.getByText("Truck 2417")).toBeTruthy();
    expect(screen.getByText("58 mph (limit 65 mph)")).toBeTruthy();
    expect(screen.getByText("0.52 g")).toBeTruthy();
    expect(screen.getByTestId("mini-map")).toBeTruthy();
    expect(container.querySelector(".gr-safety-progress")).toBeTruthy();
    expect(screen.queryByText(/Example/)).toBeNull();
  });

  test("no driver named: the truck is the title; no position: no maps", () => {
    render(<SafetyOverlay show={show("show", { ...EVENT, driver: null, lat: null, lng: null, place: null })} />);
    expect(screen.getByText("Truck 2417")).toBeTruthy();
    expect(screen.queryByTestId("fly-map")).toBeNull();
    expect(screen.queryByTestId("mini-map")).toBeNull();
  });

  test("the example page marks itself, and says why there is no video", () => {
    render(<SafetyOverlay show={show("show", { ...EVENT, video: null })} example videoStatus="none" />);
    expect(screen.getByText("Example: the latest Samsara event")).toBeTruthy();
    expect(screen.getByText("Samsara has no road video for this event.")).toBeTruthy();
  });

  test("only the facts Samsara gave", () => {
    const facts = Object.fromEntries(eventFacts({ at: EVENT.at, place: null, speedMph: null, gForce: 0, severity: "high" }));
    expect(facts.When).toBe("Dec 9, 2:14 PM CT");
    expect(facts).not.toHaveProperty("Where");
    expect(facts).not.toHaveProperty("Speed");
    expect(facts).not.toHaveProperty("Force");
    expect(facts.Severity).toBe("high");
  });
});

describe("SafetyOverlay, a clip that will not play", () => {
  test("says so instead of a black box", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const { container } = render(<SafetyOverlay show={show("show")} />);
    fireEvent.error(container.querySelector("video"));
    expect(screen.getByText("The video could not be played on this screen.")).toBeTruthy();
  });
});

describe("SafetyOverlay, shown again", () => {
  test("an event the Display page sent again is marked so", () => {
    render(<SafetyOverlay show={{ ...show("show"), again: true }} />);
    expect(screen.getByText("Shown again")).toBeTruthy();
  });
});
