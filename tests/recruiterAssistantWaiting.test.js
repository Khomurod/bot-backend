'use strict';

/**
 * Recruiter Assistant: a draft waiting for the owner's ✅ is reminded once at
 * 15 minutes; in mode Auto a reply in a conversation becomes a holding
 * "checking" at 30 (migration 0126). Stores are fakes; the SQL is in
 * tests/recruiterAssistantWaitingPg.test.js. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { reminderText, stalls, stallMinutes } = require('../lib/recruiterAssistant/waiting');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

let due = [];
let stale = [];
const calls = [];
stub('database/recruiterAssistant/approvals.js', {
  dueForReminder: async (m, within) => { calls.push(['due', m, within]); return due; },
  expireForStall: async (m) => { calls.push(['stall', m]); return stale; },
  approveAutomatically: async (id) => { calls.push(['approve', id]); },
});
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => { calls.push(['record', e]); return { inserted: true, event: { ...e, id: '900' } }; },
});

const { remindAndStall } = require('../services/recruiterAssistant/waiting');

const sent = [];
const edited = [];
const telegram = {
  sendMessage: async (chat, text, extra) => { sent.push({ chat, text, extra }); return { message_id: 1 }; },
  editMessageText: async (chat, id, _inline, text) => { edited.push({ chat, id, text }); },
};

function reset() {
  calls.length = 0; sent.length = 0; edited.length = 0; due = []; stale = [];
}

const reply = {
  id: '41', source: 'chat', action: 'reply', mode: 'auto', outcome: 'decided', chatId: '501', chatTitle: 'Rec A',
  messageIds: ['7'], draft: { messages: ['how much are you selling him for?'], confidence: 70 },
  ownerChatId: '42', ownerMessageId: 300, status: 'expired',
};
const opener = { ...reply, id: '42', source: 'scan', chatId: '-100777', draft: { messages: ['Hello'], message_id: 12 } };

test('which drafts become "checking", and when', () => {
  assert.equal(stalls(reply, 'auto'), true);
  assert.equal(stalls(reply, 'ask'), false, '"Ask me first" never sends by itself');
  assert.equal(stalls(opener, 'auto'), false, 'an opening to a post\'s author is never stalled');
  assert.equal(stallMinutes(120), 30);
  assert.equal(stallMinutes(20), 20, 'never later than the owner\'s approval time');
  const now = new Date('2026-12-09T16:20:00Z');
  const at = (min) => ({ createdAt: new Date(now.getTime() - min * 60000).toISOString() });
  assert.match(reminderText({ ...reply, ...at(17) }, { mode: 'auto', approvalMinutes: 120 }, now),
    /\(17 min\)\. With no answer at 30 min, the recruiter is told "checking"/, 'the real wait, not always 15');
  assert.match(reminderText({ ...opener, ...at(42) }, { mode: 'auto', approvalMinutes: 120 }, now), /\(42 min\)\. It expires at 120 min\./);
});

test('a reminder is a reply to the draft\'s notice', async () => {
  reset();
  due = [reply];
  await remindAndStall({ telegram, settings: { mode: 'auto', approvalMinutes: 120 } });
  assert.deepEqual(calls[0], ['due', 15, 60], 'a draft older than an hour is not reminded');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat, '42');
  assert.equal(sent[0].extra.reply_parameters.message_id, 300);
});

test('in Auto, a reply waiting 30 minutes becomes "checking", made once and sent like a sure decision', async () => {
  reset();
  stale = [reply];
  await remindAndStall({ telegram, settings: { mode: 'auto', approvalMinutes: 120, autoMinConfidence: 85 } });
  assert.deepEqual(calls.find((c) => c[0] === 'stall'), ['stall', 30]);
  const recorded = calls.find((c) => c[0] === 'record')[1];
  assert.equal(recorded.eventKey, 'stall:41', 'one holding reply per draft');
  assert.deepEqual(recorded.draft, { messages: ['checking'], stall_of: '41' });
  assert.equal(recorded.chatId, '501');
  assert.deepEqual(recorded.messageIds, ['7'], 'sent only if the recruiter\'s message is still the newest');
  assert.deepEqual(calls.find((c) => c[0] === 'approve'), ['approve', '900']);
  assert.match(edited[0].text, /No answer in 30 min: the recruiter is being told "checking" \(nothing else\)\. Answer them yourself\./);
});

test('"Ask me first" and Pause only remind; a failing store changes nothing and throws nothing', async () => {
  for (const settings of [{ mode: 'ask', approvalMinutes: 120 }, { mode: 'auto', paused: true, approvalMinutes: 120 }]) {
    reset();
    stale = [reply];
    await remindAndStall({ telegram, settings });
    assert.equal(calls.some((c) => c[0] === 'stall'), false);
  }
  reset();
  due = null;
  await remindAndStall({ telegram, settings: { mode: 'auto', approvalMinutes: 120 } });
  assert.equal(sent.length, 0);
});
