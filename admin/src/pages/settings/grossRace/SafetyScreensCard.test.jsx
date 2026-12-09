/**
 * Settings → Gross Grand Prix → Samsara events on the screens: the switch,
 * which events, the secret screen link (made, shown, replaced after a
 * confirmation) and the example page.
 */
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import SafetyScreensCard, { screenLinks } from "./SafetyScreensCard";
import * as api from "../../../api";

vi.mock("../../../api", () => ({
  getSafetyScreenSettings: vi.fn(),
  saveSafetyScreenSettings: vi.fn(),
  createSafetyScreenLink: vi.fn(),
}));

const KEY = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const base = {
  ready: true,
  enabled: true,
  hiddenBehaviors: ["unsafeParking"],
  behaviors: [
    { behavior: "followingDistance", label: "Following too close", last30Days: 180 },
    { behavior: "unsafeParking", label: "Unsafe parking", last30Days: 165 },
    { behavior: "crash", label: "Crash", last30Days: 8 },
  ],
  link: { exists: false, key: null, createdAt: null, canCreate: true },
};
const withLink = { ...base, link: { exists: true, key: KEY, createdAt: "2026-12-09T20:00:00Z", canCreate: true } };

beforeEach(() => {
  vi.clearAllMocks();
  api.getSafetyScreenSettings.mockResolvedValue(base);
});
afterEach(() => vi.restoreAllMocks());

test("the behaviours with their counts, unsafe parking unticked; Save sends the choice", async () => {
  api.saveSafetyScreenSettings.mockResolvedValue({ ...base, hiddenBehaviors: ["unsafeParking", "crash"] });
  render(<SafetyScreensCard origin="https://hub.example.com" />);
  const parking = await screen.findByRole("checkbox", { name: /Unsafe parking/ });
  expect(parking).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: /Following too close/ })).toBeChecked();
  expect(screen.getByText("180 in 30 days")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /Crash/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(api.saveSafetyScreenSettings).toHaveBeenCalledWith({ enabled: true, hiddenBehaviors: ["unsafeParking", "crash"] }));
  expect(await screen.findByText("Saved.")).toBeInTheDocument();
});

test("no link yet: no screen shows events; making one shows both boards' links and hands the key on", async () => {
  api.createSafetyScreenLink.mockResolvedValue(withLink);
  const onKey = vi.fn();
  render(<SafetyScreensCard origin="https://hub.example.com" onKey={onKey} />);
  expect(await screen.findByText(/No link yet, so no screen shows events/)).toBeInTheDocument();
  expect(onKey).toHaveBeenLastCalledWith(null);
  fireEvent.click(screen.getByRole("button", { name: "Make the screen link" }));
  expect(await screen.findByText(`https://hub.example.com/dispatch?screen=${KEY}`)).toBeInTheDocument();
  expect(screen.getByText(`https://hub.example.com/dispatchteam?screen=${KEY}`)).toBeInTheDocument();
  expect(onKey).toHaveBeenLastCalledWith(KEY);
});

test("a new link replaces the old one only after a yes", async () => {
  api.getSafetyScreenSettings.mockResolvedValue(withLink);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<SafetyScreensCard origin="https://hub.example.com" />);
  fireEvent.click(await screen.findByRole("button", { name: "Make a new link" }));
  expect(confirm).toHaveBeenCalled();
  expect(api.createSafetyScreenLink).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  api.createSafetyScreenLink.mockResolvedValue(withLink);
  fireEvent.click(screen.getByRole("button", { name: "Make a new link" }));
  await waitFor(() => expect(api.createSafetyScreenLink).toHaveBeenCalledTimes(1));
});

test("without INTEGRATION_SECRET_KEY the page says why no link can be made; the example page is linked", async () => {
  api.getSafetyScreenSettings.mockResolvedValue({ ...base, link: { ...base.link, canCreate: false } });
  render(<SafetyScreensCard origin="https://hub.example.com" />);
  expect(await screen.findByText(/no INTEGRATION_SECRET_KEY/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /link/ })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "https://hub.example.com/dispatch/examplesam" })).toHaveAttribute("href", "https://hub.example.com/dispatch/examplesam");
});

test("before the database update: says so, offers nothing", async () => {
  api.getSafetyScreenSettings.mockResolvedValue({ ready: false });
  render(<SafetyScreensCard origin="https://hub.example.com" />);
  expect(await screen.findByText(/database update for this feature has not run/)).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("screen links are built only from a key", () => {
  expect(screenLinks("https://h", null)).toBe(null);
  expect(screenLinks("https://h", "a b")).toEqual({ dispatch: "https://h/dispatch?screen=a%20b", dispatchteam: "https://h/dispatchteam?screen=a%20b" });
});
