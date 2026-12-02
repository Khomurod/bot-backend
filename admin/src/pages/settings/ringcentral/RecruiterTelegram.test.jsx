/**
 * Settings → Recruiters & Numbers → a recruiter → Telegram (owner, 2 December
 * 2026): the people who pressed Start in the leads bot are offered, someone
 * already linked to another recruiter cannot be chosen, Save sends the choice,
 * and the answer says whether the bot could write to them. Made-up people.
 */
import React from "react";
import { afterEach, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import RecruiterTelegram, { startLabel } from "./RecruiterTelegram";
import * as api from "../../../api";

vi.mock("../../../api", () => ({ setRecruiterTelegram: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); });

const ANNA = { id: 7, name: "Anna Testova", telegramUserId: null };
const STARTS = [
  { telegramUserId: "5001", name: "Anna Testova", username: "anna_t", recruiterId: null },
  { telegramUserId: "5002", name: "Boris Primerov", username: null, recruiterId: 8, recruiterName: "Boris Primerov" },
];

function renderIt(recruiter = ANNA) {
  const onSaved = vi.fn().mockResolvedValue();
  const onMessage = vi.fn();
  render(<RecruiterTelegram recruiter={recruiter} starts={STARTS} onSaved={onSaved} onMessage={onMessage} />);
  return { onSaved, onMessage };
}

test("the people who pressed Start are offered; one linked elsewhere is shown but cannot be chosen", () => {
  renderIt();
  const select = screen.getByLabelText("Telegram for Anna Testova");
  expect(select).toHaveValue("");
  expect(screen.getByRole("option", { name: "Anna Testova (@anna_t) · ID 5001" })).not.toBeDisabled();
  expect(screen.getByRole("option", { name: "Boris Primerov · ID 5002 · linked to Boris Primerov" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save Telegram" })).toBeDisabled();
});

test("SAVE links the chosen person and says the bot wrote to them", async () => {
  api.setRecruiterTelegram.mockResolvedValue({ ok: true, notified: true, telegramUserId: "5001" });
  const { onSaved, onMessage } = renderIt();
  fireEvent.change(screen.getByLabelText("Telegram for Anna Testova"), { target: { value: "5001" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Telegram" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.setRecruiterTelegram).toHaveBeenCalledWith(7, "5001");
  expect(onMessage).toHaveBeenCalledWith({ type: "success", text: "Anna Testova: Telegram linked. The bot wrote to them." });
});

test("a link the bot could not confirm is saved, and the person is asked to press Start again", async () => {
  api.setRecruiterTelegram.mockResolvedValue({ ok: true, notified: false, telegramUserId: "5001" });
  const { onMessage } = renderIt();
  fireEvent.change(screen.getByLabelText("Telegram for Anna Testova"), { target: { value: "5001" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Telegram" }));
  await waitFor(() => expect(onMessage).toHaveBeenCalled());
  expect(onMessage.mock.calls[0][0].type).toBe("error");
  expect(onMessage.mock.calls[0][0].text).toMatch(/press Start again/);
});

test("unlinking sends null; a refusal from the server is shown as it is", async () => {
  api.setRecruiterTelegram.mockRejectedValueOnce(new Error("That Telegram account is already linked to Boris Primerov."));
  const { onMessage } = renderIt({ ...ANNA, telegramUserId: "5001" });
  fireEvent.change(screen.getByLabelText("Telegram for Anna Testova"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Telegram" }));
  await waitFor(() => expect(onMessage).toHaveBeenCalled());
  expect(api.setRecruiterTelegram).toHaveBeenCalledWith(7, null);
  expect(onMessage).toHaveBeenCalledWith({ type: "error", text: "That Telegram account is already linked to Boris Primerov." });
});

test("a linked id nobody can see any more is still shown, not silently replaced", () => {
  renderIt({ ...ANNA, telegramUserId: "5009" });
  expect(screen.getByLabelText("Telegram for Anna Testova")).toHaveValue("5009");
  expect(startLabel({ telegramUserId: "1", name: null }, 7)).toBe("No name · ID 1");
});
