'use strict';

/**
 * Recruiter Assistant: the weekly digest (migration 0127). Once a week the
 * worker reads the owner's corrections and answers of the last seven days and
 * names what he did three or more times (for example "asks SAP and dry van
 * before the price"). Each such pattern reaches the owner in the Wenze bot as
 * a proposed standing order, through the closed-list proposal: applied only
 * after his ✅ (conversation.js), never by itself.
 */

const settingsStore = require('../../database/recruiterAssistant/settings');
const correctionsStore = require('../../database/recruiterAssistant/corrections');
const learningStore = require('../../database/recruiterAssistant/learning');
const conversation = require('./conversation');

const DAY_MS = 86400000;
const START_HOUR = 9;
const MIN_TIMES = 3;
const MAX_PATTERNS = 3;
const MAX_PAIRS = 150;
const WEEK_START = /^\d{4}-\d{2}-\d{2}$/;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** The Monday of `now`'s week and the hour, both in the owner's time zone. */
function localWeek(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const back = Math.max(0, DAYS.indexOf(parts.weekday));
  const monday = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - back));
  return { weekStart: monday.toISOString().slice(0, 10), hour: Number(parts.hour) };
}

/** GET /digest: whether this week's digest is due, and what it is made from. */
async function forWorker({ now = new Date() } = {}) {
  const settings = await settingsStore.getSettings();
  const { weekStart, hour } = localWeek(now, settings.timezone || 'America/Chicago');
  if (hour < START_HOUR || await correctionsStore.digestMade(weekStart)) return { due: false, weekStart };
  const since = new Date(now.getTime() - 7 * DAY_MS);
  const corrections = await correctionsStore.list({ since: since.toISOString() });
  const pairs = (await learningStore.listExamples(MAX_PAIRS)).filter((p) => new Date(p.saidAt) >= since);
  const due = corrections.length >= MIN_TIMES || pairs.length >= MIN_TIMES * 3;
  return { due, weekStart, corrections: due ? corrections : [], answers: due ? pairs : [] };
}

/** The worker's patterns, checked: seen 3+ times, a short rule each, at most three. */
function cleanPatterns(list) {
  return (Array.isArray(list) ? list : [])
    .map((p) => ({
      pattern: String(p?.pattern || '').trim().slice(0, 300),
      times: Number.isInteger(p?.times) ? p.times : 0,
      rule: String(p?.rule || '').trim().slice(0, 500),
    }))
    .filter((p) => p.pattern && p.rule && p.times >= MIN_TIMES)
    .slice(0, MAX_PATTERNS);
}

/** POST /digest: made once a week; each pattern becomes a proposal with ✅ in the bot. */
async function fromWorker(body, { telegram } = {}) {
  const weekStart = String(body?.weekStart || '');
  if (!WEEK_START.test(weekStart)) {
    const err = new Error('invalid digest');
    err.statusCode = 400;
    throw err;
  }
  const patterns = cleanPatterns(body?.patterns);
  if (!await correctionsStore.markDigest(weekStart, patterns.length)) return { made: false, proposed: 0 };
  let proposed = 0;
  for (const p of patterns) {
    const text = `📅 Weekly digest: you did this ${p.times} times this week: ${p.pattern}\nAdd it to my rules?`;
    if (await conversation.proposeUnasked({ text, change: { kind: 'change', summary: p.pattern, rules_append: p.rule }, telegram })) {
      proposed += 1;
    }
  }
  return { made: true, proposed };
}

module.exports = { forWorker, fromWorker, cleanPatterns, localWeek };
