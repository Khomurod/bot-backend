'use strict';

/**
 * Recruiter Assistant, 9 December 2026: one live draft per conversation, and
 * a chat the owner answered keeps no draft waiting. Stores are fakes; the SQL
 * is in tests/recruiterAssistantWaitingPg.test.js. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const superseded = [];
let retired = [];
let nextId = 1;
stub('database/recruiterAssistant/settings.js', {
  getSettings: async () => ({ mode: 'ask', autoMinConfidence: 85, ownerTelegramId: '42', notifyDrafts: true, approvalMinutes: 120 }),
});
stub('database/recruiterAssistant/approvals.js', {
  supersedeInChat: async (chatId, opts) => { superseded.push([chatId, opts]); return retired; },
  markAwaiting: async () => null,
  approveAutomatically: async () => null,
});
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => ({ inserted: true, event: { ...e, id: String(nextId++), status: 'recorded' } }),
  findRecentOpener: async () => null,
  openersToday: async () => 0,
  recentOpenersTo: async () => [],
  askedRecently: async () => false,
  markOwnerNotified: async () => {},
});

const { supersede } = require('../services/recruiterAssistant/approvals');
const { recordWorkerEvent } = require('../services/recruiterAssistant/events');

const edits = [];
const telegram = {
  sendMessage: async () => ({ message_id: 77 }),
  editMessageText: async (chat, id, _inline, text) => { edits.push({ chat, id, text }); },
};

function report(over = {}) {
  return {
    eventKey: `k${nextId}${Math.random().toString(36).slice(2, 6)}`, source: 'chat', chatId: '501', chatTitle: 'Rec A',
    outcome: 'decided', action: 'reply', messageIds: ['9'], reason: 'x', draft: { messages: ['ok'], confidence: 70 }, ...over,
  };
}

test('a newer decision about a conversation retires its older waiting drafts; an opening or a command does not', async () => {
  superseded.length = 0; retired = [];
  await recordWorkerEvent(report(), { telegram });
  assert.equal(superseded.length, 1);
  assert.equal(superseded[0][0], '501');
  assert.ok(superseded[0][1].newerThanId, 'only drafts older than the new one');
  await recordWorkerEvent(report({ source: 'scan', chatId: '-100777', draft: { messages: ['Hello'], message_id: 12, confidence: 90 } }), { telegram });
  await recordWorkerEvent(report({ source: 'command', draft: { messages: ['how much?'], command: 'ask' } }), { telegram });
  assert.equal(superseded.length, 1);
});

test('a retired draft\'s notice says the chat moved on, and a failing store changes nothing', async () => {
  edits.length = 0;
  retired = [{ id: '5', status: 'stale', ownerChatId: '42', ownerMessageId: 300, mode: 'ask', outcome: 'decided',
    action: 'reply', source: 'chat', chatTitle: 'Rec A', draft: { messages: ['ok'] } }];
  assert.equal(await supersede('501', { ownerMessageId: '10' }, { telegram }), 1);
  assert.equal(edits[0].id, 300);
  assert.match(edits[0].text, /Not sent: the chat moved on/);
  retired = null;
  assert.equal(await supersede('501', { ownerMessageId: '11' }, { telegram }), 0);
});
