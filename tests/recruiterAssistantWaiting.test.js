'use strict';

/**
 * Recruiter Assistant: a draft waiting for the owner's ✅ is reminded once at
 * 15 minutes (migration 0126), and nothing is ever sent by itself because a
 * draft waits (9 December 2026: a holding "checking" went to a recruiter who
 * had just said "yes, available"). Stores are fakes; the SQL is in
 * tests/recruiterAssistantWaitingPg.test.js. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { reminderText, questionReminderText } = require('../lib/recruiterAssistant/waiting');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

let due = [];
let questions = [];
const calls = [];
stub('database/recruiterAssistant/approvals.js', {
  supersedeInChat: async () => [],
  dueForReminder: async (m, within) => { calls.push(['due', m, within]); return due; },
  questionsDue: async (m, within) => { calls.push(['questions', m, within]); return questions; },
  approveAutomatically: async (id) => { calls.push(['approve', id]); },
});
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => { calls.push(['record', e]); return { inserted: true, event: { ...e, id: '900' } }; },
});

const { remindWaiting } = require('../services/recruiterAssistant/waiting');

const sent = [];
const telegram = {
  sendMessage: async (chat, text, extra) => { sent.push({ chat, text, extra }); return { message_id: 1 }; },
  editMessageText: async () => {},
};

const reply = {
  id: '41', source: 'chat', action: 'reply', mode: 'auto', chatId: '501', chatTitle: 'Rec A', messageIds: ['7'],
  draft: { messages: ['send me his cdl bro'], confidence: 70 }, ownerChatId: '42', ownerMessageId: 300,
  createdAt: '2026-12-09T18:00:00Z',
};

test('the reminder says how long the draft really waited and when it expires', () => {
  const now = new Date('2026-12-09T18:17:00Z');
  assert.equal(reminderText(reply, { approvalMinutes: 120 }, now), '⏰ Still waiting for your ✅ (17 min). It expires at 120 min.');
});

test('a waiting draft is reminded once, as a reply to its notice, and nothing is sent to the recruiter', async () => {
  calls.length = 0; sent.length = 0; due = [reply];
  await remindWaiting({ telegram, settings: { mode: 'auto', approvalMinutes: 120 } });
  assert.deepEqual(calls, [['due', 15, 60], ['questions', 15, 60]], 'no holding reply is recorded or approved');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat, '42');
  assert.equal(sent[0].extra.reply_parameters.message_id, 300);
});

test('a "Needs you" nobody answered is reminded under its notice, without a word about ✅', async () => {
  calls.length = 0; sent.length = 0; due = [];
  questions = [{ ...reply, action: 'ask_owner', draft: null, ownerMessageId: 301 }];
  await remindWaiting({ telegram, settings: { mode: 'auto', approvalMinutes: 120 } });
  questions = [];
  assert.equal(sent.length, 1);
  assert.equal(sent[0].extra.reply_parameters.message_id, 301);
  assert.equal(questionReminderText(reply, new Date('2026-12-09T18:17:00Z')), '⏰ Rec A still has no answer (17 min). It needs you.');
});

test('a failing store changes nothing and throws nothing', async () => {
  calls.length = 0; sent.length = 0; due = null;
  await remindWaiting({ telegram, settings: { mode: 'auto', approvalMinutes: 120 } });
  assert.equal(sent.length, 0);
});
