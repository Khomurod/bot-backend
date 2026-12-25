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
const { driverKey, isOpener, isFoldableQuestion, authorVerdict, OPENERS_PER_DAY } = require('../lib/recruiterAssistant/repeats');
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
const byAuthor = [];
let toAuthor = [];
let openedToday = 0;
const zones = [];
const approved = [];
stub('database/recruiterAssistant/settings.js', { getSettings: async () => ({ mode: 'auto', autoMinConfidence: 85, ownerTelegramId: '42', notifyDrafts: true, timezone: 'America/Chicago' }) });
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => {
    const row = { ...e, id: String(recorded.length + 1), status: 'recorded', autoApproved: false };
    recorded.push(row);
    return { inserted: true, event: { ...row } };
  },
  findRecentOpener: async (q) => { lookups.push(q); return earlier; },
  recentOpenersTo: async (author, days) => { byAuthor.push([author, days]); return toAuthor; },
  openersToday: async (zone) => { zones.push(zone); return openedToday; },
  askedRecently: async () => askedLately,
  markOwnerNotified: async () => {},
});
stub('database/recruiterAssistant/approvals.js', {
  supersedeInChat: async () => [],
  approveAutomatically: async (id) => { approved.push(id); },
  markAwaiting: async () => null,
});

const { recordWorkerEvent, validate } = require('../services/recruiterAssistant/events');

const told = [];
const telegram = { sendMessage: async (chat, text) => { told.push(text); return { message_id: told.length }; } };

function reset() {
  recorded.length = 0; lookups.length = 0; told.length = 0; approved.length = 0;
  earlier = null; askedLately = false; byAuthor.length = 0; toAuthor = []; openedToday = 0; zones.length = 0;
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

test('the 13th opening of a day is recorded, never sent or asked about', async () => {
  reset();
  openedToday = OPENERS_PER_DAY - 1;
  await recordWorkerEvent(opener(), { telegram });
  assert.deepEqual(approved, ['1'], 'the 12th goes');
  assert.deepEqual(zones, ['America/Chicago'], 'a day in the owner\'s time zone');
  openedToday = OPENERS_PER_DAY;
  const out = await recordWorkerEvent(opener({ draft: { ...opener().draft, held_by: ['not in your rules: X'] } }), { telegram });
  assert.equal(recorded[1].action, 'silent');
  assert.match(recorded[1].reason, /^Not offered: 12 openings already went out today/);
  assert.deepEqual(approved, ['1']);
  assert.deepEqual(out, { inserted: true, notified: false });
  await recordWorkerEvent(opener({ source: 'chat', chatId: '501', draft: { messages: ['got you'], confidence: 92 } }), { telegram });
  assert.deepEqual(approved, ['1', '3'], 'a reply in a conversation has no such limit');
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

test('a recruiter written to this week: the same driver by name folds, another name goes, no name waits', () => {
  const at = '2026-12-08T22:23:10Z';
  assert.equal(authorVerdict('DOE SAM', []), null);
  assert.equal(authorVerdict('DOE SAM', [{ id: '1', driverKey: 'DOE SAM', createdAt: at }]).verdict, 'fold');
  assert.equal(authorVerdict('DOE SAM', [{ id: '1', driverKey: 'ROE JANE', createdAt: at }]), null);
  assert.equal(authorVerdict('DOE SAM', [{ id: '1', driverKey: null, createdAt: at }]).verdict, 'hold');
  assert.equal(authorVerdict(null, [{ id: '1', driverKey: 'ROE JANE', createdAt: at }]).verdict, 'hold');
});

test('the same recruiter reposts a driver with other words and no name: it waits for ✅, never goes by itself', async () => {
  reset();
  toAuthor = [{ id: '111', chatTitle: 'Group A', createdAt: '2026-12-08T22:23:10Z', messageId: 40, driverKey: null }];
  await recordWorkerEvent(opener({ draft: { messages: ['Hello'], message_id: 77, author_id: '601', post_key: POST, confidence: 92 } }), { telegram });
  assert.deepEqual(byAuthor, [['601', 7]]);
  assert.equal(recorded[0].action, 'reply');
  assert.deepEqual(recorded[0].draft.held_by, ['already written to on 2026-12-08 22:23 UTC about post #40: same driver?']);
  assert.deepEqual(approved, [], 'held: not sent by itself in Auto');
  assert.match(told[0], /Your call first: already written to on 2026-12-08 22:23 UTC about post #40: same driver\?/);
  reset();
  toAuthor = [{ id: '111', chatTitle: 'Group A', createdAt: '2026-12-08T22:23:10Z', messageId: 40, driverKey: 'DOE SAM' }];
  await recordWorkerEvent(opener(), { telegram });
  assert.equal(recorded[0].action, 'silent', 'the same driver by name, days later');
  assert.equal(recorded[0].draft.repeat_of, '111');
});
