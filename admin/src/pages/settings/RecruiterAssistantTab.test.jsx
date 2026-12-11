/**
 * Settings → Recruiter Assistant.
 *
 * Shadow stays disabled while anything is missing (the server says what, and
 * refuses it too); credentials go one way only and the fields empty after a
 * save; a person who has not pressed Start is told so. Made-up ids.
 */
import React from "react";
import { expect, test, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import RecruiterAssistantTab from "./RecruiterAssistantTab";
import * as api from "../../api";

vi.mock("../../api", () => ({
  getRecruiterAssistant: vi.fn(),
  updateRecruiterAssistant: vi.fn(),
  saveRecruiterAssistantCredentials: vi.fn(),
  clearRecruiterAssistantCredentials: vi.fn(),
  sendRecruiterAssistantTestMessage: vi.fn(),
  refreshRecruiterAssistantTelegram: vi.fn(),
  getRecruiterAssistantChat: vi.fn(),
  sendRecruiterAssistantChat: vi.fn(),
  sendRecruiterAssistantPhotos: vi.fn(),
  decideRecruiterAssistantProposal: vi.fn(),
  removeRecruiterAssistantLesson: vi.fn(),
  chooseRecruiterAssistantChoice: vi.fn(),
}));

const DAY = { from: "06:00", to: "21:00" };
const SETTINGS = {
  mode: "off", paused: false, timezone: "America/Chicago",
  schedule: { mon: DAY, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY, sun: DAY },
  model: "claude-sonnet-5-5", dailyBudgetUsd: 5, scanIntervalMinutes: 30, scanChatIds: [], watchFolderId: null,
  watchChatIds: [], rulesText: "", maxCpm: 85, minExperienceYears: 2, maxDriverAge: 60, maxPercentPay: 30,
  maxFeeUsd: 0, hourlySendCap: 20, approvalMinutes: 120, ownerTelegramId: null,
  ownerVerifiedAt: null, notifyDrafts: true,
  credentials: { telegramApiId: false, telegramApiHash: false, telegramSession: false, anthropicKey: false, canStore: true, unreadable: false },
};
const VIEW = {
  settings: SETTINGS,
  missing: ["Save the owner and send the test message.", "Enter the Anthropic API key."],
  models: [{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (recommended)" }],
  availableModes: ["off", "shadow", "ask"],
  worker: { running: false, blocked: "switched off (Settings → Recruiter Assistant)" },
  spentTodayUsd: 0,
  recent: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.getRecruiterAssistant.mockResolvedValue(VIEW);
  api.updateRecruiterAssistant.mockImplementation(async (patch) => ({ ...VIEW, settings: { ...SETTINGS, ...patch } }));
  api.saveRecruiterAssistantCredentials.mockResolvedValue(VIEW);
  api.getRecruiterAssistantChat.mockResolvedValue({ messages: [], running: true });
});

test("off by default; Shadow is disabled and the page says what is missing", async () => {
  render(<RecruiterAssistantTab />);
  const shadow = await screen.findByLabelText(/Shadow: reads and drafts, sends nothing/i);
  expect(shadow).toBeDisabled();
  expect(screen.getByLabelText(/^Off$/)).toBeChecked();
  expect(screen.getByText(/Enter the Anthropic API key/)).toBeTruthy();
});

test("Shadow can be chosen once nothing is missing, and saves only the mode", async () => {
  api.getRecruiterAssistant.mockResolvedValue({ ...VIEW, missing: [] });
  render(<RecruiterAssistantTab />);
  fireEvent.click(await screen.findByLabelText(/Shadow: reads and drafts/i));
  await waitFor(() => expect(api.updateRecruiterAssistant).toHaveBeenCalledWith({ mode: "shadow" }));
});

test("credentials are sent once and the fields are emptied after the save", async () => {
  render(<RecruiterAssistantTab />);
  const key = await screen.findByLabelText(/Anthropic API key/i);
  fireEvent.change(key, { target: { value: "sk-ant-test-made-up-value-1234567890" } });
  fireEvent.click(screen.getAllByRole("button", { name: /^Save$/ })[1]);
  await waitFor(() => expect(api.saveRecruiterAssistantCredentials).toHaveBeenCalledWith({
    telegramApiId: "", telegramApiHash: "", telegramSession: "", anthropicKey: "sk-ant-test-made-up-value-1234567890",
  }));
  await waitFor(() => expect(screen.getByLabelText(/Anthropic API key/i)).toHaveValue(""));
});

test("a failed credentials save keeps what was typed", async () => {
  api.saveRecruiterAssistantCredentials.mockRejectedValue(new Error('The Anthropic API key starts with "sk-ant-".'));
  render(<RecruiterAssistantTab />);
  const key = await screen.findByLabelText(/Anthropic API key/i);
  fireEvent.change(key, { target: { value: "wrong" } });
  fireEvent.click(screen.getAllByRole("button", { name: /^Save$/ })[1]);
  expect(await screen.findByText(/starts with "sk-ant-"/)).toBeTruthy();
  expect(screen.getByLabelText(/Anthropic API key/i)).toHaveValue("wrong");
});

test("the owner is numbers only, and a person who has not pressed Start is told so", async () => {
  api.getRecruiterAssistant.mockResolvedValue({ ...VIEW, settings: { ...SETTINGS, ownerTelegramId: "1234567" } });
  api.sendRecruiterAssistantTestMessage.mockResolvedValue({ ok: false, message: "This person has not pressed Start on the bot yet." });
  render(<RecruiterAssistantTab />);
  const input = await screen.findByLabelText(/Your Telegram user ID/i);
  fireEvent.change(input, { target: { value: "12a3" } });
  expect(input).toHaveValue("123");
  fireEvent.change(input, { target: { value: "1234567" } });
  fireEvent.click(screen.getByRole("button", { name: /Send test message/i }));
  expect(await screen.findByText(/has not pressed Start on the bot yet/)).toBeTruthy();
});

test("a closed day is saved as null and the hours as typed", async () => {
  render(<RecruiterAssistantTab />);
  fireEvent.click(await screen.findByLabelText(/^Sunday$/));
  fireEvent.change(screen.getByLabelText(/Monday from/i), { target: { value: "07:00" } });
  const saves = screen.getAllByRole("button", { name: /^Save$/ });
  fireEvent.click(saves[saves.length - 1]);
  await waitFor(() => expect(api.updateRecruiterAssistant).toHaveBeenCalled());
  const patch = api.updateRecruiterAssistant.mock.calls[0][0];
  expect(patch.schedule.sun).toBeNull();
  expect(patch.schedule.mon).toEqual({ from: "07:00", to: "21:00" });
  expect(patch.model).toBe("claude-sonnet-5-5");
  expect(patch.hourlySendCap).toBe(20);
  expect(patch.approvalMinutes).toBe(120);
});

test("Ask me first is offered and, like Shadow, needs nothing missing", async () => {
  render(<RecruiterAssistantTab />);
  expect(await screen.findByLabelText(/Ask me first: sends a draft only after your/i)).toBeDisabled();
});

test("folders are chosen by name from the owner's Telegram, and saved by id", async () => {
  api.getRecruiterAssistant.mockResolvedValue({
    ...VIEW,
    settings: {
      ...SETTINGS,
      credentials: { ...SETTINGS.credentials, telegramSession: true },
      telegramInfo: { me: { id: "777", name: "Owner" }, folders: [
        { id: 5, title: "3rd parties", groups: 6, people: 95 }, { id: 9, title: "Driver offers", groups: 2, people: 0 },
      ] },
    },
  });
  render(<RecruiterAssistantTab />);
  const scan = await screen.findByLabelText(/Folder of recruiter groups to scan/i);
  expect(screen.getByText(/Logged in as Owner/)).toBeTruthy();
  fireEvent.change(scan, { target: { value: "9" } });
  fireEvent.change(screen.getByLabelText(/Folder of recruiters you talk with/i), { target: { value: "5" } });
  const saves = screen.getAllByRole("button", { name: /^Save$/ });
  fireEvent.click(saves[2]);
  await waitFor(() => expect(api.updateRecruiterAssistant).toHaveBeenCalled());
  const patch = api.updateRecruiterAssistant.mock.calls[0][0];
  expect(patch.scanFolderId).toBe(9);
  expect(patch.watchFolderId).toBe(5);
  expect(patch.scanChatIds).toEqual([]);
});

test("Refresh the list asks the server to read the folders again", async () => {
  api.getRecruiterAssistant.mockResolvedValue({
    ...VIEW, settings: { ...SETTINGS, credentials: { ...SETTINGS.credentials, telegramSession: true } },
  });
  api.refreshRecruiterAssistantTelegram.mockResolvedValue({ outcome: "started" });
  render(<RecruiterAssistantTab />);
  fireEvent.click(await screen.findByRole("button", { name: /Refresh the list/i }));
  expect(await screen.findByText(/Reading your Telegram folders/)).toBeTruthy();
});

test("the owner writes to the assistant and a proposed change is applied only on ✅", async () => {
  const proposal = { summary: "Raise the limit", settings: { dailyBudgetUsd: 25 }, rulesAppend: null, rulesReplace: null };
  api.sendRecruiterAssistantChat.mockResolvedValue({ running: true, messages: [
    { id: "1", role: "owner", text: "raise the limit to 25", status: "answered" },
    { id: "2", role: "assistant", text: "I will raise it to $25. Press ✅.", proposal, proposalStatus: "proposed" },
  ] });
  api.decideRecruiterAssistantProposal.mockResolvedValue({ ok: true, text: "Applied.", messages: [], view: VIEW });
  render(<RecruiterAssistantTab />);
  const box = await screen.findByLabelText(/Message to the assistant/i);
  fireEvent.change(box, { target: { value: "raise the limit to 25" } });
  fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
  await waitFor(() => expect(api.sendRecruiterAssistantChat).toHaveBeenCalledWith("raise the limit to 25"));
  expect(await screen.findByText(/dailyBudgetUsd: 25/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
  await waitFor(() => expect(api.decideRecruiterAssistantProposal).toHaveBeenCalledWith("2", true));
});

test("several changes in one proposal are listed, with one ✅ for all", async () => {
  const proposal = { summary: "3 rules", settings: { maxCpm: 85 }, rulesAdds: ["Lease only for team drivers.", "Small pets are OK."],
    rulesReplaces: [{ old: "500 miles is fine", new: "500 miles is a no" }] };
  api.sendRecruiterAssistantChat.mockResolvedValue({ running: true, messages: [
    { id: "1", role: "owner", text: "lease only for teams, small pets OK, 500 miles = no", status: "answered" },
    { id: "2", role: "assistant", text: "Press ✅.", proposal, proposalStatus: "proposed" },
  ] });
  render(<RecruiterAssistantTab />);
  const box = await screen.findByLabelText(/Message to the assistant/i);
  fireEvent.change(box, { target: { value: "lease only for teams, small pets OK, 500 miles = no" } });
  fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
  expect(await screen.findByText(/new standing order: Small pets are OK\./)).toBeTruthy();
  expect(screen.getByText(/"500 miles is fine" becomes "500 miles is a no"/)).toBeTruthy();
  expect(screen.getByText(/One ✅ applies all 4/)).toBeTruthy();
});

test("photos for HIRING are attached and sent with the words", async () => {
  api.sendRecruiterAssistantPhotos.mockResolvedValue({ running: true, messages: [
    { id: "1", role: "owner", text: "send to hiring, from April", status: "pending" },
  ] });
  render(<RecruiterAssistantTab />);
  const box = await screen.findByLabelText(/Message to the assistant/i);
  const front = new File(["a"], "front.jpg", { type: "image/jpeg" });
  const back = new File(["b"], "back.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText(/Photos for HIRING/i), { target: { files: [front, back] } });
  expect(screen.getByText(/2 photo\(s\): front\.jpg, back\.jpg/)).toBeTruthy();
  fireEvent.change(box, { target: { value: "send to hiring, from April" } });
  fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
  await waitFor(() => expect(api.sendRecruiterAssistantPhotos).toHaveBeenCalledWith("send to hiring, from April", [front, back]));
  expect(api.sendRecruiterAssistantChat).not.toHaveBeenCalledWith("send to hiring, from April");
});

test("a contact is added by name and Telegram id, and saved as a list", async () => {
  render(<RecruiterAssistantTab />);
  fireEvent.click(await screen.findByRole("button", { name: /Add a person or group/i }));
  fireEvent.change(screen.getByLabelText(/Contact 1 name/i), { target: { value: "Dispatch John" } });
  fireEvent.change(screen.getByLabelText(/Contact 1 Telegram id/i), { target: { value: "12a3456789" } });
  const saves = screen.getAllByRole("button", { name: /^Save$/ });
  fireEvent.click(saves[3]);
  await waitFor(() => expect(api.updateRecruiterAssistant).toHaveBeenCalledWith({ contacts: [{ name: "Dispatch John", chatId: "123456789" }] }));
});

test("what it learned: the lessons in the owner's words, Remove, and the count of past answers", async () => {
  const lesson = { id: "3", text: "Не пиши «bro»", source: "bot", createdAt: "2026-12-08T10:00:00Z", context: "Draft: hi bro" };
  api.getRecruiterAssistant.mockResolvedValue({ ...VIEW, learning: { lessons: [lesson], examples: { count: 42, newest: "2026-12-07T10:00:00Z" } } });
  api.removeRecruiterAssistantLesson.mockResolvedValue({ ...VIEW, learning: { lessons: [], examples: { count: 42 } } });
  render(<RecruiterAssistantTab />);
  expect(await screen.findByText(/Не пиши «bro»/)).toBeTruthy();
  expect(screen.getByText(/About a draft: Draft: hi bro/)).toBeTruthy();
  expect(screen.getByText(/42 answers you gave recruiters/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(api.removeRecruiterAssistantLesson).toHaveBeenCalledWith("3"));
  expect(await screen.findByText(/Lesson #3 removed/)).toBeTruthy();
  expect(screen.getByText(/No lessons yet/)).toBeTruthy();
});

test("Auto is a mode, and how sure it must be is saved from the select", async () => {
  api.getRecruiterAssistant.mockResolvedValue({ ...VIEW, missing: [], availableModes: ["off", "shadow", "ask", "auto"] });
  render(<RecruiterAssistantTab />);
  expect(await screen.findByLabelText(/Auto: sends by itself when sure/)).not.toBeDisabled();
  fireEvent.change(screen.getByLabelText("How sure it must be to send by itself"), { target: { value: "90" } });
  await waitFor(() => expect(api.updateRecruiterAssistant).toHaveBeenCalledWith({ autoMinConfidence: 90 }));
});

test("what the models cost: per model, the cascade, and the trial estimate; the trial switch", async () => {
  api.getRecruiterAssistant.mockResolvedValue({
    ...VIEW,
    settings: { ...SETTINGS, model: "claude-sonnet-5-5", cascadeTrial: false },
    modelStats: {
      days: 7,
      byModel: [{ model: "claude-sonnet-5-5", decisions: 12, costUsd: 0.4 }],
      cascade: [],
      trial: { compared: 10, haikuAlone: 7, haikuAloneAgreed: 6, haikuCostUsd: 0.01, chosenCostUsd: 0.3, estimatedCascadeCostUsd: 0.1 },
    },
  });
  render(<RecruiterAssistantTab />);
  expect(await screen.findByText(/What the models cost \(last 7 days\)/)).toBeTruthy();
  expect(screen.getByText(/Haiku alone would have decided 7 \(70%\); of those it chose the/)).toBeTruthy();
  expect(screen.getByText(/it would have been about \$0.10/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/Trial of "cheapest first"/));
  await waitFor(() => expect(api.updateRecruiterAssistant).toHaveBeenCalledWith({ cascadeTrial: true }));
});

test("HIRING posts by command: the chat and the tag are saved; a question's option is pressed once", async () => {
  api.getRecruiterAssistantChat.mockResolvedValue({
    running: true,
    messages: [{ id: "9", role: "assistant", text: "Which chat?", chosen: null,
      choices: [{ label: "Ali R", value: "501" }, { label: "Bob", value: "502" }] }],
  });
  api.chooseRecruiterAssistantChoice.mockResolvedValue({ ok: true, messages: [], running: true });
  render(<RecruiterAssistantTab />);
  fireEvent.change(await screen.findByLabelText("Post to this chat (Telegram id)"), { target: { value: "-100777" } });
  fireEvent.change(screen.getByLabelText("Reply under every post"), { target: { value: "please check his mvr @x" } });
  const card = screen.getByText("HIRING posts by command").closest(".card");
  fireEvent.click(card.querySelector("button.btn-primary"));
  await waitFor(() => expect(api.updateRecruiterAssistant).toHaveBeenCalledWith({ hiringChatId: "-100777", hiringTagText: "please check his mvr @x" }));
  fireEvent.click(await screen.findByRole("button", { name: "Bob" }));
  await waitFor(() => expect(api.chooseRecruiterAssistantChoice).toHaveBeenCalledWith("9", 1));
});
