'use strict';

/**
 * Recruiter Assistant, stage 4 ("Auto", migration 0121): a decision the model
 * is at least `autoMinConfidence` percent sure of is approved without the
 * owner's ✅ and the owner is told; anything less, anything the guards held,
 * and every question waits for ✅ (or the owner) exactly as in "Ask me first";
 * Pause and Off hand nothing out. Stores are in-memory fakes; the real SQL is
 * in tests/recruiterAssistantApprovalsPg.test.js. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { sendPlan, noticeFor } = require('../lib/recruiterAssistant/messages');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

let settings;
const rows = new Map();
let nextId = 1;
stub('database/recruiterAssistant/settings.js', { getSettings: async () => settings });
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => {
    const id = String(nextId++);
    const row = { ...e, id, status: 'recorded', ownerChatId: null, ownerMessageId: null, autoApproved: false };
    rows.set(id, row);
    return { inserted: true, event: { ...row } };
  },
  markOwnerNotified: async () => {},
  findRecentOpener: async () => null,
  recentOpenersTo: async () => [],
  askedRecently: async () => false,
});
stub('database/recruiterAssistant/approvals.js', {
  supersedeInChat: async () => [],
  markAwaiting: async (id, chat, msg) => {
    const r = rows.get(String(id));
    if (r.status !== 'recorded') return null;
    Object.assign(r, { status: 'awaiting', ownerChatId: String(chat), ownerMessageId: msg });
    return { ...r };
  },
  approveAutomatically: async (id, chat, msg) => {
    const r = rows.get(String(id));
    if (r.status !== 'recorded') return null;
    Object.assign(r, { status: 'approved', autoApproved: true, ownerChatId: chat, ownerMessageId: msg });
    return { ...r };
  },
  expireOld: async () => [],
  failAbandoned: async () => [],
  sentLastHour: async () => 0,
  claimApproved: async (n) => {
    const out = [];
    for (const r of rows.values()) {
      if (out.length >= n) break;
      if (r.status === 'approved') { r.status = 'sending'; out.push({ ...r }); }
    }
    return out;
  },
});
stub('services/recruiterAssistant/worker.js', { workerStatus: () => ({ running: true }) });

const { recordWorkerEvent, validate } = require('../services/recruiterAssistant/events');
const approvals = require('../services/recruiterAssistant/approvals');

const told = [];
const telegram = {
  sendMessage: async (chat, text, extra) => { told.push({ chat, text, extra }); return { message_id: 500 + told.length }; },
  editMessageText: async () => {},
};

function report(over = {}) {
  return {
    eventKey: `k${nextId}-${Math.random().toString(36).slice(2, 8)}`, source: 'chat', chatId: '501', chatTitle: 'Recruiter A',
    messageIds: ['7'], outcome: 'decided', action: 'reply', reason: 'fits the rules',
    draft: { messages: ['still available?'], confidence: 92 }, ...over,
  };
}

test.beforeEach(() => {
  settings = { mode: 'auto', paused: false, ownerTelegramId: '777', notifyDrafts: false, autoMinConfidence: 85, hourlySendCap: 20, approvalMinutes: 120 };
  rows.clear();
  told.length = 0;
});

test('the plan: sure enough in Auto sends by itself; less, held or a question asks; Ask always asks; Shadow never sends', () => {
  const e = (mode, draft, action = 'reply') => ({ mode, outcome: 'decided', action, draft });
  assert.equal(sendPlan(e('auto', { messages: ['hi'], confidence: 85 }), 85), 'auto');
  assert.equal(sendPlan(e('auto', { messages: ['hi'], confidence: 84 }), 85), 'ask');
  assert.equal(sendPlan(e('auto', { messages: ['hi'] }), 85), 'ask', 'no confidence said is not sure');
  assert.equal(sendPlan(e('auto', { messages: ['hi'], confidence: 99, held_by: ['money'] }), 85), 'ask');
  assert.equal(sendPlan(e('auto', { messages: ['hi'], confidence: 99 }, 'ask_owner'), 85), 'none', 'a question is the owner\'s');
  assert.equal(sendPlan(e('auto', { messages: [], confidence: 99, actions: [{ type: 'send', to: '1', messages: ['x'] }] }, 'post_hiring'), 85), 'auto');
  assert.equal(sendPlan(e('ask', { messages: ['hi'], confidence: 100 }), 85), 'ask');
  assert.equal(sendPlan(e('shadow', { messages: ['hi'], confidence: 100 }), 85), 'none');
  assert.equal(sendPlan(e('auto', { messages: ['hi'], confidence: 90 }), 95), 'ask', 'the owner\'s bar counts');
  assert.equal(sendPlan({ ...e('ask', { messages: ['hi'] }), autoApproved: true }, 85), 'auto', 'sent by itself stays so');
});

test('sure enough: approved without ✅ and the owner is told, with no buttons, even with drafts switched off', async () => {
  const out = await recordWorkerEvent(report(), { telegram });
  assert.deepEqual(out, { inserted: true, notified: true });
  const row = [...rows.values()][0];
  assert.equal(row.status, 'approved');
  assert.equal(row.autoApproved, true);
  assert.equal(row.ownerMessageId, 501);
  assert.match(told[0].text, /sending by itself/);
  assert.match(told[0].text, /Sure: 92%/);
  assert.equal(told[0].extra.reply_markup, undefined);
  const items = await approvals.claimForWorker({ telegram });
  assert.deepEqual(items.map((i) => i.id), [row.id]);
});

test('not sure enough: it waits for the owner\'s ✅ and says why', async () => {
  await recordWorkerEvent(report({ draft: { messages: ['still available?'], confidence: 78 } }), { telegram });
  const row = [...rows.values()][0];
  assert.equal(row.status, 'awaiting');
  assert.match(told[0].text, /send this\?/);
  assert.match(told[0].text, /Not sure enough to send by itself \(sure: 78%, it needs 85%\)/);
  assert.equal(told[0].extra.reply_markup.inline_keyboard[0][0].callback_data, `rasd:${row.id}:y`);
  assert.deepEqual(await approvals.claimForWorker({ telegram }), []);
});

test('a question to the owner is never sent by itself', async () => {
  await recordWorkerEvent(report({ action: 'ask_owner', draft: { messages: ['maybe this?'], confidence: 99 } }), { telegram });
  assert.equal([...rows.values()][0].status, 'recorded');
  assert.match(told[0].text, /Needs you/);
  assert.equal(told[0].extra.reply_markup, undefined);
});

test('the notice did not arrive: sure enough still goes (that is what Auto means)', async () => {
  const down = { sendMessage: async () => { throw Object.assign(new Error('down'), { code: 'ETIMEDOUT' }); } };
  const out = await recordWorkerEvent(report(), { telegram: down });
  assert.equal(out.notified, false);
  const row = [...rows.values()][0];
  assert.equal(row.status, 'approved');
  assert.equal(row.ownerMessageId, null);
});

test('Pause and Off hand nothing out', async () => {
  await recordWorkerEvent(report(), { telegram });
  settings.paused = true;
  assert.deepEqual(await approvals.claimForWorker({ telegram }), []);
  settings = { ...settings, paused: false, mode: 'off' };
  assert.deepEqual(await approvals.claimForWorker({ telegram }), []);
  settings.mode = 'auto';
  assert.equal((await approvals.claimForWorker({ telegram })).length, 1);
});

test('the reported confidence is kept only as a whole number from 0 to 100', () => {
  assert.equal(validate(report(), 'auto').draft.confidence, 92);
  for (const bad of [101, -1, 85.5, '90', null]) {
    assert.equal(validate(report({ draft: { messages: ['x'], confidence: bad } }), 'auto').draft.confidence, undefined, String(bad));
  }
});

test('/recruiter has an Auto button; it is hidden while Auto is on', () => {
  const { keyboard, CALLBACK_PATTERN, MODE_CODES } = require('../services/recruiterAssistant/ownerControl');
  assert.equal(MODE_CODES.mu, 'auto');
  assert.ok(CALLBACK_PATTERN.test('rast:mu'));
  const codes = (s) => keyboard(s).inline_keyboard[1].map((b) => b.callback_data);
  assert.deepEqual(codes({ mode: 'ask', paused: false }), ['rast:ms', 'rast:mu', 'rast:mo']);
  assert.deepEqual(codes({ mode: 'auto', paused: false }), ['rast:ms', 'rast:ma', 'rast:mo']);
  assert.match(noticeFor({ mode: 'auto', outcome: 'decided', action: 'reply', chatTitle: 'R', draft: { messages: ['hi'], confidence: 90 } }), /Pause it with \/recruiter/);
});
