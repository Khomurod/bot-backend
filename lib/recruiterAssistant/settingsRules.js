'use strict';

/**
 * Recruiter Assistant settings — what a value may be, and when the feature may
 * leave 'off'. Pure: the store (database/recruiterAssistant/settings.js) uses
 * it to refuse a bad save in words, the worker supervisor uses `missingToRun`
 * to decide whether to start the worker at all.
 *
 * docs/architecture/recruiter-assistant.md.
 *
 * 'ask' (stage 3) sends a draft only after the owner's ✅ on it. 'auto'
 * (stage 4, migration 0121) sends by itself what the model is at least
 * `autoMinConfidence` percent sure of, and asks ✅ for everything else.
 */

const ALL_MODES = Object.freeze(['off', 'shadow', 'ask', 'auto']);
const AVAILABLE_MODES = Object.freeze(['off', 'shadow', 'ask', 'auto']);

/** The models the owner may choose between, cheapest last. Ids exactly as Anthropic names them. */
const MODELS = Object.freeze([
  Object.freeze({ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (recommended)' }),
  Object.freeze({ id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (smartest, about twice the cost)' }),
  Object.freeze({ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest, simpler answers)' }),
  // Migration 0122: cheapest first, a stronger model only when not sure (recruiter-assistant/cascade.py).
  Object.freeze({ id: 'cascade', label: 'Cheapest first: Haiku, then Sonnet, then Opus when not sure' }),
]);

const DAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
const MAX_CHATS = 50;
const MAX_CONTACTS = 30;
const MAX_RULES_CHARS = 40000;
const LIMITS = Object.freeze({
  dailyBudgetUsd: [1, 100],
  scanIntervalMinutes: [5, 240],
  maxCpm: [40, 150],
  minExperienceYears: [0, 10],
  maxDriverAge: [40, 90],
  maxPercentPay: [0, 50],
  maxFeeUsd: [0, 5000],
  hourlySendCap: [1, 60],
  approvalMinutes: [10, 1440],
  // Below 70 the worker itself turns a decision into a question to the owner.
  autoMinConfidence: [70, 100],
});
/** A Telegram chat id: a non-zero integer that fits a signed 64-bit column. */
const CHAT_ID = /^-?[1-9]\d{0,18}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

function minutesOf(hhmm) {
  const m = TIME.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * One window per day, `from` before `to`, both HH:MM. A day may be null
 * (closed). A window across midnight is refused rather than guessed at.
 *
 * @returns {{value?: object, error?: string}}
 */
function normaliseSchedule(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'The schedule must list each day of the week.' };
  }
  const value = {};
  for (const day of DAYS) {
    const w = input[day];
    if (w === null || w === undefined || w === false) {
      value[day] = null;
      continue;
    }
    const from = String(w.from || '').trim();
    const to = String(w.to || '').trim();
    const a = minutesOf(from);
    const b = minutesOf(to);
    if (a === null || b === null) return { error: `The ${day} hours must look like 06:00 and 21:00.` };
    if (a >= b) return { error: `On ${day} the start must be before the end (no window across midnight).` };
    value[day] = { from, to };
  }
  return { value };
}

/**
 * A list of Telegram chat ids, as text so a 64-bit id is never rounded by
 * JavaScript. Accepts an array or text separated by commas, spaces or lines.
 *
 * @returns {{value?: string[], error?: string}}
 */
function normaliseChatIds(input, label) {
  let items;
  if (Array.isArray(input)) items = input;
  else if (input === null || input === undefined || input === '') items = [];
  else if (typeof input === 'string') items = input.split(/[\s,;]+/);
  else return { error: `${label}: give a list of Telegram chat ids.` };
  const out = [];
  for (const raw of items) {
    const text = String(raw).trim();
    if (!text) continue;
    if (!CHAT_ID.test(text)) return { error: `${label}: "${text.slice(0, 24)}" is not a Telegram chat id.` };
    if (BigInt(text) > 9223372036854775807n || BigInt(text) < -9223372036854775808n) {
      return { error: `${label}: "${text.slice(0, 24)}" is too large to be a Telegram chat id.` };
    }
    if (!out.includes(text)) out.push(text);
  }
  if (out.length > MAX_CHATS) return { error: `${label}: at most ${MAX_CHATS} chats.` };
  return { value: out };
}

function numberIn(value, [lo, hi], label, { integer = false } = {}) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n))) return { error: `${label} must be a number.` };
  if (n < lo || n > hi) return { error: `${label} must be between ${lo} and ${hi}.` };
  return { value: n };
}

function positiveUserId(value, label) {
  if (value === null || value === undefined || value === '') return { value: null };
  const text = String(value).trim();
  if (!/^[1-9]\d{0,18}$/.test(text)) return { error: `${label} must be a Telegram user id (digits only).` };
  return { value: text };
}

/**
 * The people and groups the assistant may also write to (migration 0119):
 * a name the owner uses and a Telegram chat id, each once.
 * @returns {{value?: object[], error?: string}}
 */
function normaliseContacts(input) {
  if (!Array.isArray(input)) return { error: 'Contacts must be a list.' };
  if (input.length > MAX_CONTACTS) return { error: `At most ${MAX_CONTACTS} contacts.` };
  const out = [];
  for (const c of input) {
    const name = String(c?.name ?? '').trim().slice(0, 60);
    const chatId = String(c?.chatId ?? '').trim();
    if (!name) return { error: 'Every contact needs a name.' };
    if (!CHAT_ID.test(chatId)) return { error: `"${name}": the Telegram id must be digits (a group's starts with -).` };
    if (out.some((x) => x.chatId === chatId || x.name.toLowerCase() === name.toLowerCase())) {
      return { error: `"${name}" is listed twice.` };
    }
    out.push({ name, chatId });
  }
  return { value: out };
}

/**
 * Check every field the patch names; fields it leaves out are not looked at.
 *
 * @returns {{values: object, error?: string}} `values` holds the normalised
 *   fields of the patch, camelCase, ready for the store.
 */
function validatePatch(patch = {}) {
  const values = {};
  const fail = (error) => ({ values, error });
  if (patch.mode !== undefined) {
    if (!ALL_MODES.includes(patch.mode)) return fail('Unknown mode.');
    if (!AVAILABLE_MODES.includes(patch.mode)) {
      return fail(`The "${patch.mode}" mode is not built yet. For now choose Off, Shadow or Ask me first.`);
    }
    values.mode = patch.mode;
  }
  if (patch.paused !== undefined) values.paused = Boolean(patch.paused);
  if (patch.notifyDrafts !== undefined) values.notifyDrafts = Boolean(patch.notifyDrafts);
  if (patch.cascadeTrial !== undefined) values.cascadeTrial = Boolean(patch.cascadeTrial);
  // Migration 0123: where the owner's HIRING command posts (a test group first), and the reply under it.
  if (patch.hiringChatId !== undefined) {
    const id = patch.hiringChatId === null || patch.hiringChatId === '' ? null : String(patch.hiringChatId).trim();
    if (id !== null && !/^-?[1-9]\d{0,18}$/.test(id)) return fail('The HIRING chat must be a Telegram chat id (example: -1001234567890).');
    values.hiringChatId = id;
  }
  if (patch.hiringTagText !== undefined) {
    const tag = String(patch.hiringTagText || '').trim();
    if (tag.length > 300) return fail('The tag under a HIRING post is at most 300 characters.');
    if (/https?:\/\/|www\.|t\.me\//i.test(tag)) return fail('The tag under a HIRING post may not contain a link.');
    values.hiringTagText = tag;
  }
  if (patch.timezone !== undefined) {
    if (!isValidTimeZone(patch.timezone)) return fail('Unknown time zone (example: America/Chicago).');
    values.timezone = patch.timezone.trim();
  }
  if (patch.schedule !== undefined) {
    const r = normaliseSchedule(patch.schedule);
    if (r.error) return fail(r.error);
    values.schedule = r.value;
  }
  if (patch.model !== undefined) {
    if (!MODELS.some((m) => m.id === patch.model)) return fail('Choose one of the listed Claude models.');
    values.model = patch.model;
  }
  const numeric = [
    ['dailyBudgetUsd', 'The daily limit', false],
    ['scanIntervalMinutes', 'The scan interval', true],
    ['maxCpm', 'The CPM ceiling', true],
    ['minExperienceYears', 'The minimum experience', false],
    ['maxDriverAge', 'The age limit', true],
    ['maxPercentPay', 'The highest percentage of gross', true],
    ['maxFeeUsd', 'The highest fee it may agree to', true],
    ['hourlySendCap', 'The sends per hour', true],
    ['approvalMinutes', 'The time a draft waits for your answer', true],
    ['autoMinConfidence', 'How sure it must be to send by itself', true],
  ];
  for (const [key, label, integer] of numeric) {
    if (patch[key] === undefined) continue;
    const r = numberIn(patch[key], LIMITS[key], label, { integer });
    if (r.error) return fail(r.error);
    values[key] = r.value;
  }
  for (const [key, label] of [['scanChatIds', 'Groups to scan'], ['watchChatIds', 'Chats to watch']]) {
    if (patch[key] === undefined) continue;
    const r = normaliseChatIds(patch[key], label);
    if (r.error) return fail(r.error);
    values[key] = r.value;
  }
  for (const [key, label] of [['watchFolderId', 'The folder of recruiters'], ['scanFolderId', 'The folder of groups to scan']]) {
    if (patch[key] === undefined) continue;
    if (patch[key] === null || patch[key] === '') values[key] = null;
    else {
      const r = numberIn(patch[key], [1, 255], label, { integer: true });
      if (r.error) return fail(r.error);
      values[key] = r.value;
    }
  }
  if (patch.contacts !== undefined) {
    const r = normaliseContacts(patch.contacts);
    if (r.error) return fail(r.error);
    values.contacts = r.value;
  }
  if (patch.rulesText !== undefined) {
    const text = String(patch.rulesText ?? '');
    if (text.length > MAX_RULES_CHARS) return fail(`The rules text is longer than ${MAX_RULES_CHARS} characters.`);
    values.rulesText = text;
  }
  if (patch.ownerTelegramId !== undefined) {
    const r = positiveUserId(patch.ownerTelegramId, 'The owner');
    if (r.error) return fail(r.error);
    values.ownerTelegramId = r.value;
  }
  return { values };
}

/**
 * What is still missing before the worker may run, in words, for a settings
 * object as the store shapes it. Empty list = may run.
 */
function missingToRun(s) {
  const missing = [];
  if (!s) return ['The settings could not be read.'];
  if (!s.ownerTelegramId || !s.ownerVerifiedAt) missing.push('Save the owner and send the test message.');
  const c = s.credentials || {};
  if (!c.telegramApiId || !c.telegramApiHash || !c.telegramSession) missing.push('Enter the Telegram login (API ID, API hash, session).');
  if (!c.anthropicKey) missing.push('Enter the Anthropic API key.');
  if (c.unreadable) missing.push('The saved credentials cannot be opened with this server\'s key; enter them again.');
  if (!String(s.rulesText || '').trim()) missing.push('Write the hiring rules and style.');
  const sources = (s.scanChatIds || []).length + (s.watchChatIds || []).length
    + (s.watchFolderId ? 1 : 0) + (s.scanFolderId ? 1 : 0);
  if (!sources) missing.push('Choose at least one Telegram folder (or chat) to read.');
  return missing;
}

module.exports = {
  ALL_MODES,
  AVAILABLE_MODES,
  MODELS,
  DAYS,
  LIMITS,
  MAX_CHATS,
  MAX_RULES_CHARS,
  isValidTimeZone,
  normaliseSchedule,
  normaliseChatIds,
  normaliseContacts,
  MAX_CONTACTS,
  validatePatch,
  missingToRun,
};
