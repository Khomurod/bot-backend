'use strict';

/**
 * Recruiter Assistant, stage 3 ("Ask me first"): a draft goes to the owner
 * with ✅ / ✖; only the owner, on that very message, can approve it; a second
 * press changes nothing; the worker gets an approved draft once, within the
 * hourly cap; what happened is told on the same notice. Stores are in-memory
 * fakes here; tests/recruiterAssistantApprovalsPg.test.js runs the real SQL.
 * Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

let settings;
const rows = new Map();
let sentLastHour = 0;
let nextId = 1;
stub('database/recruiterAssistant/settings.js', { getSettings: async () => settings });
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => {
    const id = String(nextId++);
    const row = { ...e, id, outcome: e.outcome, status: 'recorded', ownerChatId: null, ownerMessageId: null };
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
  getEvent: async (id) => (rows.has(String(id)) ? { ...rows.get(String(id)) } : null),
  markAwaiting: async (id, chat, msg) => {
    const r = rows.get(String(id));
    if (r.status !== 'recorded') return null;
    Object.assign(r, { status: 'awaiting', ownerChatId: String(chat), ownerMessageId: msg });
    return { ...r };
  },
  decide: async (id, approve) => {
    const r = rows.get(String(id));
    if (!r || r.status !== 'awaiting') return null;
    r.status = r.tooOld ? 'expired' : (approve ? 'approved' : 'rejected');
    return { ...r };
  },
  expireOld: async () => [],
  failAbandoned: async () => [],
  sentLastHour: async () => sentLastHour,
  claimApproved: async (n) => {
    const out = [];
    for (const r of rows.values()) {
      if (out.length >= n) break;
      if (r.status === 'approved') { r.status = 'sending'; out.push({ ...r }); }
    }
    return out;
  },
  finishSend: async (id, outcome, error) => {
    const r = rows.get(String(id));
    if (!r || r.status !== 'sending') return null;
    Object.assign(r, { status: outcome, sendError: error });
    return { ...r };
  },
});
stub('services/recruiterAssistant/worker.js', { workerStatus: () => ({ running: true }) });

const { recordWorkerEvent } = require('../services/recruiterAssistant/events');
const approvals = require('../services/recruiterAssistant/approvals');

const OWNER = '777';
const told = [];
const edits = [];
let nextMessageId = 500;
const telegram = {
  sendMessage: async (chat, text, extra) => { told.push({ chat, text, extra }); nextMessageId += 1; return { message_id: nextMessageId }; },
  editMessageText: async (chat, messageId, _inline, text) => { edits.push({ chat, messageId, text }); },
};
const draftEvent = (over = {}) => ({
  eventKey: `k${nextId}`, source: 'chat', chatId: '-100555', chatTitle: 'Recruiter A', messageIds: ['42'],
  outcome: 'decided', action: 'reply', draft: { messages: ['still available?'] }, reason: 'fits', ...over,
});

test.beforeEach(() => {
  settings = {
    mode: 'ask', paused: false, ownerTelegramId: OWNER, notifyDrafts: false, approvalMinutes: 120, hourlySendCap: 2,
  };
  rows.clear();
  told.length = 0;
  edits.length = 0;
  sentLastHour = 0;
});

async function askedDraft() {
  await recordWorkerEvent(draftEvent(), { telegram });
  const row = [...rows.values()].at(-1);
  return { row, messageId: told.at(-1).extra.reply_markup ? row.ownerMessageId : null };
}

test('in Ask me first a draft comes with ✅ / ✖ even with drafts switched off, and waits', async () => {
  const { row } = await askedDraft();
  const markup = told[0].extra.reply_markup.inline_keyboard[0];
  assert.deepEqual(markup.map((b) => b.callback_data), [`rasd:${row.id}:y`, `rasd:${row.id}:n`]);
  assert.match(told[0].text, /send this\?/);
  assert.equal(row.status, 'awaiting');
  assert.equal(row.ownerMessageId, 501);
});

test('in Shadow nothing waits and there are no buttons', async () => {
  settings.mode = 'shadow';
  settings.notifyDrafts = true;
  await recordWorkerEvent(draftEvent({ mode: 'shadow' }), { telegram });
  assert.equal(told[0].extra.reply_markup, undefined);
  assert.equal([...rows.values()][0].status, 'recorded');
});

test('only the owner, in the private chat, on that very message, can answer', async () => {
  const { row } = await askedDraft();
  const data = `rasd:${row.id}:y`;
  const messageId = row.ownerMessageId;
  assert.deepEqual(await approvals.press({ data, telegramUserId: 9, chatType: 'private', messageId }), { text: '' });
  assert.deepEqual(await approvals.press({ data, telegramUserId: 777, chatType: 'group', messageId }), { text: '' });
  assert.deepEqual(await approvals.press({ data, telegramUserId: 777, chatType: 'private', messageId: 999 }), { text: '' });
  assert.equal(row.status, 'awaiting');
  const ok = await approvals.press({ data, telegramUserId: 777, chatType: 'private', messageId });
  assert.equal(ok.status, 'approved');
  const again = await approvals.press({ data: `rasd:${row.id}:n`, telegramUserId: 777, chatType: 'private', messageId });
  assert.match(again.text, /Already answered \(approved\)/);
  assert.equal(row.status, 'approved');
});

test('✖ skips it, and a press too late sends nothing', async () => {
  const { row } = await askedDraft();
  const out = await approvals.press({ data: `rasd:${row.id}:n`, telegramUserId: 777, chatType: 'private', messageId: row.ownerMessageId });
  assert.equal(out.status, 'rejected');
  const second = await askedDraft();
  second.row.tooOld = true;
  const late = await approvals.press({ data: `rasd:${second.row.id}:y`, telegramUserId: 777, chatType: 'private', messageId: second.row.ownerMessageId });
  assert.equal(late.status, 'expired');
});

test('the worker gets approved drafts once, within the hourly cap, only in Ask me first', async () => {
  for (let i = 0; i < 3; i += 1) {
    const { row } = await askedDraft();
    await approvals.press({ data: `rasd:${row.id}:y`, telegramUserId: 777, chatType: 'private', messageId: row.ownerMessageId });
  }
  sentLastHour = 1;
  const first = await approvals.claimForWorker({ telegram });
  assert.equal(first.length, 1, 'cap 2, one already sent this hour');
  assert.deepEqual(Object.keys(first[0]).sort(), ['action', 'chatId', 'decidedAt', 'draft', 'id', 'messageIds', 'source']);
  const second = await approvals.claimForWorker({ telegram });
  assert.notEqual(second[0].id, first[0].id, 'a claimed draft is not handed out again');
  sentLastHour = 2;
  assert.equal((await approvals.claimForWorker({ telegram })).length, 0, 'the hour is full');
  settings.mode = 'shadow';
  sentLastHour = 0;
  assert.deepEqual(await approvals.claimForWorker({ telegram }), []);
});

test('the worker\'s report is told on the same notice, once; a bad report is refused', async () => {
  const { row } = await askedDraft();
  await approvals.press({ data: `rasd:${row.id}:y`, telegramUserId: 777, chatType: 'private', messageId: row.ownerMessageId });
  await approvals.claimForWorker({ telegram });
  assert.equal(await approvals.reportFromWorker(row.id, { outcome: 'sent' }, { telegram }), true);
  assert.equal(await approvals.reportFromWorker(row.id, { outcome: 'sent' }, { telegram }), false);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].messageId, row.ownerMessageId);
  assert.match(edits[0].text, /Status: ✅ Sent\./);
  await assert.rejects(approvals.reportFromWorker(row.id, { outcome: 'deleted' }, { telegram }), /invalid result/);
  await assert.rejects(approvals.reportFromWorker('1; DROP', { outcome: 'sent' }, { telegram }), /invalid result/);
});

test('posting to HIRING asks only when it is spelled out as actions to the hiring chat', async () => {
  await recordWorkerEvent(draftEvent({ action: 'post_hiring', draft: { messages: ['Company driver - 80 CPM'] } }), { telegram });
  assert.equal(told.length, 0, 'drafts are switched off and a bare caption waits for nothing');
  await recordWorkerEvent(draftEvent({
    action: 'post_hiring',
    draft: { actions: [
      { type: 'forward', to: '-1004349', from_chat: '-100555', message_ids: [40, 41] },
      { type: 'send', to: '-1004349', messages: ['Company driver - 80 CPM'] },
    ] },
  }), { telegram });
  assert.ok(told[0].extra.reply_markup, 'the post waits for ✅');
  assert.match(told[0].text, /forward 2 message\(s\) to -1004349/);
});
