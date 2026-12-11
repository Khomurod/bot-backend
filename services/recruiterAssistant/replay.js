'use strict';

/**
 * Recruiter Assistant: a paid replay of past decisions (migration 0128). The
 * owner, 11 December 2026: run inside the worker (the model key never leaves
 * the server), queued only by a super admin, never by a recruiter, read-only on
 * Telegram, pictures pulled at run time and never kept, stopped at $3, and the
 * answer a pass/fail table with no message text.
 *
 * Cases: {name, notice | eventId, expect} (a past conversation decision, by
 * the bot's id of its notice or its own id), {name, at, chat, expect} (by when
 * its notice reached the owner and the chat's title: the ids the owner sees in
 * his own Telegram are not the bot's), {name, band: {from, to, min, max}} (every
 * conversation reply of a certainty band between two days), or {name,
 * hiringMessageId, expect} (a Safety answer in the HIRING chat).
 */

const replays = require('../../database/recruiterAssistant/replays');
const settingsStore = require('../../database/recruiterAssistant/settings');
const trust = require('../../lib/recruiterAssistant/trust');

const MAX_CASES = 80;
const MAX_CAP = 3;
const ID = /^[1-9]\d{0,18}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EXPECT_KEYS = ['action', 'messages_lack', 'messages_have', 'held', 'held_by_has', 'hiring_post', 'add_phone_to',
  'no_add_phone_to', 'confidence_at_least', 'reply_type', 'relay'];
const OUTCOMES = ['pass', 'fail', 'report', 'error', 'skipped', 'not found', 'not replayed'];

class ReplayError extends Error {}

function cleanExpect(expect) {
  const out = {};
  for (const key of EXPECT_KEYS) {
    if (expect && expect[key] !== undefined) out[key] = JSON.parse(JSON.stringify(expect[key]).slice(0, 500));
  }
  return out;
}

/** The admin's request, checked. */
function cleanRequest(body) {
  const list = body?.cases;
  if (!Array.isArray(list) || !list.length || list.length > MAX_CASES) throw new ReplayError('1 to 80 cases');
  const capUsd = body.capUsd === undefined ? MAX_CAP : Number(body.capUsd);
  if (!(capUsd > 0 && capUsd <= MAX_CAP)) throw new ReplayError('the cap is at most $3');
  const cases = list.map((c, n) => {
    const name = String(c?.name || `case ${n + 1}`).slice(0, 80);
    if (c?.band) {
      const { from, to } = c.band;
      const min = Number(c.band.min);
      const max = Number(c.band.max);
      if (!DAY.test(String(from)) || !DAY.test(String(to)) || !(min >= 0 && max <= 100 && min <= max)) throw new ReplayError(`${name}: band`);
      return { name, band: { from, to, min, max } };
    }
    if (ID.test(String(c?.hiringMessageId ?? ''))) return { name, hiringMessageId: String(c.hiringMessageId), expect: cleanExpect(c.expect) };
    if (c?.at && !Number.isNaN(new Date(c.at).getTime()) && String(c.chat || '').trim()) {
      return { name, at: new Date(c.at).toISOString(), chat: String(c.chat).slice(0, 200), expect: cleanExpect(c.expect) };
    }
    if (ID.test(String(c?.notice ?? '')) || ID.test(String(c?.eventId ?? ''))) {
      return { name, notice: c.notice ? String(c.notice) : null, eventId: c.eventId ? String(c.eventId) : null, expect: cleanExpect(c.expect) };
    }
    throw new ReplayError(`${name}: needs a notice, an eventId, at + chat, a band or a hiringMessageId`);
  });
  return { cases, capUsd };
}

async function queue(body, adminId = null) {
  const { cases, capUsd } = cleanRequest(body);
  const row = await replays.create(cases, capUsd, adminId);
  return { id: row.id, status: row.status, cases: cases.length, capUsd };
}

function chatItem(name, e, expect) {
  return {
    name, kind: 'chat', eventId: e.eventId, chatId: e.chatId, messageIds: e.messageIds, expect,
    old: { confidence: e.confidence, status: e.status, action: e.action },
  };
}

/** GET /internal/replay: the next queued replay with its cases looked up, or {job: null}. */
async function forWorker() {
  const job = await replays.claim();
  if (!job) return { job: null };
  const items = [];
  const notRun = [];
  for (const c of job.cases) {
    if (c.band) {
      for (const e of await replays.band(c.band)) items.push(chatItem(`${c.name} #${e.eventId}`, e, {}));
    } else if (c.hiringMessageId) {
      items.push({ name: c.name, kind: 'relay', hiringMessageId: c.hiringMessageId, expect: c.expect || {} });
    } else {
      const e = c.at ? await replays.findEventAt(c.at, c.chat) : await replays.findEvent(c);
      if (!e) notRun.push({ name: c.name, outcome: 'not found' });
      else if (!['chat', 'catch_up'].includes(e.source) || !e.chatId) notRun.push({ name: c.name, eventId: e.eventId, outcome: 'not replayed', note: `a ${e.source} decision` });
      else items.push(chatItem(c.name, e, c.expect || {}));
    }
  }
  return { job: { id: job.id, capUsd: job.capUsd, items, notRun } };
}

function num(v) {
  return Number.isFinite(Number(v)) ? Number(v) : null;
}

/** One row of the table: what the worker found, and whether it would now go by itself. No message text is kept. */
function cleanRow(r, ownerMin) {
  const held = (Array.isArray(r?.held) ? r.held : []).slice(0, 6).map((h) => String(h).slice(0, 60));
  const messages = (Array.isArray(r?.messages) ? r.messages : []).map((m) => String(m)).slice(0, 5);
  const row = {
    name: String(r?.name || '').slice(0, 100),
    kind: ['chat', 'relay'].includes(r?.kind) ? r.kind : null,
    eventId: ID.test(String(r?.eventId ?? '')) ? String(r.eventId) : null,
    outcome: OUTCOMES.includes(r?.outcome) ? r.outcome : 'error',
    action: r?.action ? String(r.action).slice(0, 20) : null,
    replyType: trust.REPLY_TYPES.includes(r?.replyType) ? r.replyType : null,
    confidence: num(r?.confidence),
    old: r?.old ? { confidence: num(r.old.confidence), status: r.old.status ? String(r.old.status).slice(0, 20) : null } : null,
    held,
    checks: Object.fromEntries(Object.entries(r?.checks || {}).slice(0, 12).map(([k, v]) => [String(k).slice(0, 30), Boolean(v)])),
    note: r?.note ? String(r.note).slice(0, 120) : null,
    costUsd: num(r?.costUsd) || 0,
  };
  if (row.kind === 'chat' && row.action) {
    const event = { source: 'chat', action: row.action, draft: { messages, reply_type: row.replyType } };
    const bar = trust.autoMinFor(event, ownerMin, {}) || ownerMin;
    row.bar = bar;
    row.wouldAuto = row.action === 'reply' && messages.length > 0 && !held.length && row.confidence !== null && row.confidence >= bar;
  }
  return row;
}

/** POST /internal/replay/:id: the worker's table. */
async function fromWorker(id, body) {
  if (!ID.test(String(id))) throw new ReplayError('id');
  const settings = await settingsStore.getSettings();
  const ownerMin = Number(settings.autoMinConfidence) || 85;
  const results = (Array.isArray(body?.results) ? body.results : []).slice(0, 200).map((r) => cleanRow(r, ownerMin));
  const moved = await replays.finish(String(id), { results, costUsd: num(body?.costUsd) || 0, error: body?.error || null });
  return { saved: Boolean(moved) };
}

async function view(id) {
  if (!ID.test(String(id))) throw new ReplayError('id');
  return replays.get(String(id));
}

module.exports = { queue, forWorker, fromWorker, view, cleanRequest, cleanRow, ReplayError };
