'use strict';

/**
 * Recruiter Assistant: one driver, one opening; one "Needs you" per chat in 15
 * minutes; a pick outside the owner's rules waits for ✅ (8 December 2026).
 * Stores are fakes; the SQL is in tests/recruiterAssistantRepeatsPg.test.js.
 * Made-up names and ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { driverKey, isOpener, isFoldableQuestion } = require('../lib/recruiterAssistant/repeats');
const { noticeFor, sendPlan } = require('../lib/recruiterAssistant/messages');

const ROOT = path.resolve(__dirname, '..');
// A post key is 16 hex digits (recruiter-assistant/scanning.py).
const POST = 'a'.repeat(16);

function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const recorded = [];
const lookups = [];
let earlier = null;
let askedLately = false;
const approved = [];
stub('database/recruiterAssistant/settings.js', { getSettings: async () => ({ mode: 'auto', autoMinConfidence: 85, ownerTelegramId: '42', notifyDrafts: true }) });
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => {
    const row = { ...e, id: String(recorded.length + 1), status: 'recorded', autoApproved: false };
    recorded.push(row);
    return { inserted: true, event: { ...row } };
  },
  findRecentOpener: async (q) => { lookups.push(q); return earlier; },
  askedRecently: async () => askedLately,
  markOwnerNotified: async () => {},
});
stub('database/recruiterAssistant/approvals.js', {
  approveAutomatically: async (id) => { approved.push(id); },
  markAwaiting: async () => null,
});

const { recordWorkerEvent, validate } = require('../services/recruiterAssistant/events');

const told = [];
const telegram = { sendMessage: async (chat, text) => { told.push(text); return { message_id: told.length }; } };

function reset() {
  recorded.length = 0; lookups.length = 0; told.length = 0; approved.length = 0;
  earlier = null; askedLately = false;
}

function opener(over = {}) {
  return {
    eventKey: `o${Math.random().toString(36).slice(2, 10)}`, source: 'scan', chatId: '-100777', chatTitle: 'Group B',
    outcome: 'decided', action: 'reply', messageIds: ['12'],
    draft: { messages: ['Hello'], message_id: 12, author_id: '601', post_key: POST, driver: 'Sam J. Doe', confidence: 92 },
    ...over,
  };
}

test('a driver name is compared without case, order, accents or initials; one word is no name', () => {
  assert.equal(driverKey('Sam J. Doe'), 'DOE SAM');
  assert.equal(driverKey('DOE SAM'), 'DOE SAM');
  assert.equal(driverKey('Sám Doé'), 'DOE SAM');
  assert.equal(driverKey('Sam'), null);
  assert.equal(driverKey(''), null);
});

test('only a scan pick is an opening; only a plain question about a chat folds', () => {
  assert.equal(isOpener({ source: 'scan', action: 'reply', draft: { message_id: 1 } }), true);
  assert.equal(isOpener({ source: 'chat', action: 'reply', draft: { messages: ['x'] } }), false);
  assert.equal(isFoldableQuestion({ action: 'ask_owner', chatId: '501', draft: { messages: [] } }), true);
  assert.equal(isFoldableQuestion({ action: 'ask_owner', chatId: '501', draft: { always_tell: true } }), false);
  assert.equal(isFoldableQuestion({ action: 'ask_owner', chatId: '-100777', draft: { message_id: 3 } }), false);
  assert.equal(isFoldableQuestion({ action: 'ask_owner', chatId: '501', draft: { actions: [{ type: 'send' }] } }), false);
});

test('the worker\'s driver, post key and always_tell are kept only in their shape', () => {
  const draft = validate(opener(), 'auto').draft;
  assert.equal(draft.driver, 'Sam J. Doe');
  assert.equal(draft.driver_key, 'DOE SAM');
  assert.equal(draft.post_key, POST);
  const bad = validate(opener({ draft: { messages: ['x'], message_id: 12, post_key: 'NOT-HEX', always_tell: 'yes' } }), 'auto').draft;
  assert.equal(bad.post_key, undefined);
  assert.equal(bad.always_tell, undefined);
  assert.equal(validate(opener({ draft: { messages: ['x'], always_tell: true } }), 'auto').draft.always_tell, true);
});

test('the first opening for a driver goes; the same driver within the day is recorded silently', async () => {
  reset();
  await recordWorkerEvent(opener(), { telegram });
  assert.deepEqual(lookups[0], { authorId: '601', postKey: POST, driverKey: 'DOE SAM', hours: 24 });
  assert.equal(recorded[0].action, 'reply');
  assert.deepEqual(approved, ['1'], 'sure enough in Auto: sent');
  earlier = { id: '1', chatTitle: 'Group A', messageId: 12 };
  const out = await recordWorkerEvent(opener({ chatId: '-100888', messageIds: ['40'] }), { telegram });
  assert.equal(recorded[1].action, 'silent');
  assert.equal(recorded[1].draft.repeat_of, '1');
  assert.match(recorded[1].reason, /^Already offered: the same driver as post #12 in Group A/);
  assert.deepEqual(approved, ['1'], 'the repeat is not sent');
  assert.equal(told.length, 1, 'and the owner is not told');
  assert.deepEqual(out, { inserted: true, notified: false });
});

test('a second "Needs you" about the same chat within 15 minutes is recorded, not told', async () => {
  reset();
  const question = (over = {}) => ({
    eventKey: `q${Math.random().toString(36).slice(2, 10)}`, source: 'chat', chatId: '501', chatTitle: 'Rec A',
    outcome: 'decided', action: 'ask_owner', messageIds: ['7'], reason: 'unclear', draft: { messages: [] }, ...over,
  });
  await recordWorkerEvent(question(), { telegram });
  askedLately = true;
  const out = await recordWorkerEvent(question({ messageIds: ['8'] }), { telegram });
  assert.equal(out.repeat, true);
  assert.equal(told.length, 1);
  assert.equal(recorded.length, 2, 'still on the page');
  await recordWorkerEvent(question({ messageIds: ['9'], draft: { messages: [], always_tell: true } }), { telegram });
  assert.equal(told.length, 2, 'a phone that was not added is always told');
});

test('a pick that says what the rules do not cover waits for ✅ even when sure', () => {
  const event = {
    mode: 'auto', source: 'scan', outcome: 'decided', action: 'reply', chatTitle: 'Group B',
    draft: { messages: ['Hello'], message_id: 12, confidence: 95, held_by: ['not in your rules: SOME STATUS'] },
  };
  assert.equal(sendPlan(event, 85), 'ask');
  assert.match(noticeFor(event, { autoMinConfidence: 85 }), /Your call first: not in your rules: SOME STATUS\./);
  assert.doesNotMatch(noticeFor(event, { autoMinConfidence: 85 }), /Not sure enough/);
});
