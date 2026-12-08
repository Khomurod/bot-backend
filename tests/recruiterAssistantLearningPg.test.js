'use strict';

/**
 * Recruiter Assistant learning against a real PostgreSQL (migration 0120): a
 * lesson is kept word for word and removed once; a past answer is kept once
 * however often it is read; what the assistant sent is remembered so it is
 * never learned from; a /learn answer leaves the owner's message `answered`.
 * Made-up words.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

const ALL_MIGRATIONS = allMigrationsSql();
const MIGRATION = fs.readFileSync(
  path.join(__dirname, '..', 'database', 'migrations', '0120_recruiter_assistant_learning.sql'), 'utf8',
);

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: ALL_MIGRATIONS });
  await h.query(MIGRATION); // run twice: it must be idempotent
  const layer = h.loadDataLayer(['recruiterAssistant/learning', 'recruiterAssistant/events', 'recruiterAssistant/messages', 'pool']);
  return { h, learning: layer['recruiterAssistant/learning'], events: layer['recruiterAssistant/events'], messages: layer['recruiterAssistant/messages'] };
}

test('a lesson is kept word for word, oldest first, and removed once', { skip: skipWithoutPg() }, async (t) => {
  const { h, learning } = await setup(t);
  const a = await learning.addLesson('bot', 'Не пиши «bro»', 'Draft: hi bro');
  const b = await learning.addLesson('page', 'ask for the MVR first');
  assert.deepEqual((await learning.activeLessons()).map((l) => [l.id, l.text, l.context]),
    [[a.id, 'Не пиши «bro»', 'Draft: hi bro'], [b.id, 'ask for the MVR first', null]]);
  assert.equal(await learning.removeLesson(a.id), true);
  assert.equal(await learning.removeLesson(a.id), false);
  assert.deepEqual((await learning.activeLessons()).map((l) => l.id), [b.id]);
  await assert.rejects(h.query("INSERT INTO recruiter_assistant_lessons (source, text) VALUES ('sms', 'x')"), /check constraint/);
  await assert.rejects(h.query("INSERT INTO recruiter_assistant_lessons (source, text) VALUES ('page', '')"), /check constraint/);
});

test('a past answer is kept once, however often its chat is read', { skip: skipWithoutPg() }, async (t) => {
  const { learning } = await setup(t);
  const pair = { chatId: '501', ownerMessageId: '7', saidAt: '2026-12-01T10:00:00Z', recruiterText: 'solo driver?', ownerReply: 'send CDL' };
  const later = { ...pair, ownerMessageId: '9', saidAt: '2026-12-02T10:00:00Z', ownerReply: 'and MVR' };
  assert.equal(await learning.addExamples([pair, later]), 2);
  assert.equal(await learning.addExamples([pair]), 0);
  assert.deepEqual((await learning.listExamples()).map((e) => e.ownerReply), ['and MVR', 'send CDL']);
  const summary = await learning.examplesSummary();
  assert.equal(summary.count, 2);
  assert.equal(new Date(summary.newest).toISOString(), '2026-12-02T10:00:00.000Z');
});

test('what the assistant sent is remembered, so it is never learned from', { skip: skipWithoutPg() }, async (t) => {
  const { learning, events } = await setup(t);
  const { event } = await events.recordEvent({
    eventKey: 'k1', mode: 'ask', source: 'chat', chatId: '501', messageIds: ['5'], outcome: 'decided', action: 'reply',
  });
  assert.deepEqual(await learning.sentByAssistant(), []);
  await learning.recordSentIds(event.id, [{ chatId: '501', messageId: '6' }, { chatId: '424242', messageId: '80' }]);
  assert.deepEqual((await learning.sentByAssistant()).sort(), ['424242:80', '501:6']);
});

test('an answer the hub gives itself leaves the owner\'s message answered, not failed', { skip: skipWithoutPg() }, async (t) => {
  const { messages } = await setup(t);
  const m = await messages.addOwnerMessage('page', '/learn no bro');
  await messages.answerDirectly(m.id, 'Learned (#1).', 'answered');
  const other = await messages.addOwnerMessage('page', 'status?');
  await messages.answerDirectly(other.id, 'not running');
  const byId = Object.fromEntries((await messages.recent(10)).map((x) => [x.id, x.status]));
  assert.equal(byId[m.id], 'answered');
  assert.equal(byId[other.id], 'failed');
});
