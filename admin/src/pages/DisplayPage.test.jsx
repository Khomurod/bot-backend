/**
 * Communications → Display: "Show the latest Samsara event" sends it to the
 * screens and says what was sent, or why nothing was; the screens list says
 * which board (opened with the link) asked lately.
 */
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import DisplayPage, { ScreensStatus } from "./DisplayPage";
import * as api from "../api";

vi.mock("../api", () => ({
  getSafetyScreens: vi.fn(),
  replayLatestSafetyEvent: vi.fn(),
}));

const NOW = Date.parse("2026-12-09T20:30:00Z");
const fresh = new Date(Date.now() - 5_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  api.getSafetyScreens.mockResolvedValue({ screens: { dispatchers: fresh, teams: null } });
});
afterEach(() => vi.restoreAllMocks());

test("the button sends the latest event and says which one", async () => {
  api.replayLatestSafetyEvent.mockResolvedValue({
    replay: { id: "r1", event: { label: "Harsh braking", driver: "Test Driver", truck: "2417", at: "2026-12-09T20:14:05Z", place: "Amarillo, Texas" } },
    screens: { dispatchers: fresh, teams: fresh },
  });
  render(<DisplayPage />);
  fireEvent.click(screen.getByRole("button", { name: "Show the latest Samsara event" }));
  expect(await screen.findByText(/Sent to the screens: Harsh braking: Test Driver, Truck 2417, Dec 9, 2:14 PM CT, near Amarillo, Texas/)).toBeTruthy();
  expect(api.replayLatestSafetyEvent).toHaveBeenCalledTimes(1);
});

test("nothing to show: the server's reason is on the page", async () => {
  api.replayLatestSafetyEvent.mockRejectedValue(new Error("The latest events have no road video yet. Try again in a few minutes."));
  render(<DisplayPage />);
  fireEvent.click(screen.getByRole("button", { name: "Show the latest Samsara event" }));
  expect(await screen.findByText(/no road video yet/)).toBeTruthy();
});

test("no screen with the link is on: the page says so and where to make the link", async () => {
  api.getSafetyScreens.mockResolvedValue({ screens: { dispatchers: null, teams: null } });
  render(<DisplayPage />);
  expect(await screen.findByText(/No screen opened with the secret link is on right now/)).toBeTruthy();
  expect(screen.getByRole("link", { name: /Settings → Gross Grand Prix/ })).toHaveAttribute("href", "#settings/grossrace");
  await waitFor(() => expect(screen.getAllByText("not seen since the server started")).toHaveLength(2));
});

test("each board: on when it asked within the minute, else when it was last seen", () => {
  render(<ScreensStatus now={NOW} screens={{ dispatchers: new Date(NOW - 8_000).toISOString(), teams: new Date(NOW - 20 * 60_000).toISOString() }} />);
  expect(screen.getByText("on, asked 8 s ago")).toBeTruthy();
  expect(screen.getByText("last seen, asked 20 min ago")).toBeTruthy();
});
