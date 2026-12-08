'use strict';

/**
 * Recruiter Assistant repeats against a real PostgreSQL: the first opening for
 * the same post or the same driver within the day is found (a folded one and
 * an old one are not), and a "Needs you" told about a chat in the last 15
 * minutes is seen. Made-up ids and names.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'pool']);
  return { h, events: layer['recruiterAssistant/events'] };
}

// A post key is 16 hex digits (recruiter-assistant/scanning.py).
const POST = 'a'.repeat(16);
const OTHER_POST = 'b'.repeat(16);

let n = 0;
function event(over = {}) {
  n += 1;
  return {
    eventKey: `rp-${n}`, mode: 'auto', source: 'scan', chatId: '-100777', chatTitle: 'Group A', messageIds: ['12'],
    outcome: 'decided', action: 'reply',
    draft: { messages: ['Hello'], message_id: 12, author_id: '601', post_key: POST, driver_key: 'DOE SAM' },
    ...over,
  };
}

test('the first opening for the same post or driver within the day is found', { skip: skipWithoutPg() }, async (t) => {
  const { h, events } = await setup(t);
  const query = { authorId: '601', postKey: POST, driverKey: 'DOE SAM', hours: 24 };
  assert.equal(await events.findRecentOpener(query), null);
  await events.recordEvent(event({ action: 'silent' }));
  assert.equal(await events.findRecentOpener(query), null, 'a folded repeat was never offered');
  const { event: first } = await events.recordEvent(event());
  assert.deepEqual(await events.findRecentOpener(query), { id: first.id, chatTitle: 'Group A', messageId: 12 });
  assert.equal((await events.findRecentOpener({ ...query, authorId: '602', driverKey: null }))?.id, undefined,
    'the same words from another author are another post');
  assert.equal((await events.findRecentOpener({ authorId: '603', postKey: OTHER_POST, driverKey: 'DOE SAM' }))?.id, first.id,
    'the same driver from another author');
  assert.equal(await events.findRecentOpener({ authorId: '601', postKey: null, driverKey: null }), null);
  await h.query("UPDATE recruiter_assistant_events SET created_at = NOW() - INTERVAL '25 hours'");
  assert.equal(await events.findRecentOpener(query), null, 'older than a day');
});

test('a "Needs you" told about a chat in the last 15 minutes is seen; a scan pick is not one', { skip: skipWithoutPg() }, async (t) => {
  const { h, events } = await setup(t);
  const ask = (over = {}) => event({ source: 'chat', chatId: '501', action: 'ask_owner', draft: null, ...over });
  const { event: first } = await events.recordEvent(ask());
  const { event: second } = await events.recordEvent(ask());
  assert.equal(await events.askedRecently('501', second.id, 15), false, 'the first was not told');
  await events.markOwnerNotified(first.id);
  assert.equal(await events.askedRecently('501', second.id, 15), true);
  assert.equal(await events.askedRecently('501', first.id, 15), false, 'not itself');
  assert.equal(await events.askedRecently('502', second.id, 15), false, 'another chat');
  const { event: pick } = await events.recordEvent(event({ chatId: '-100888', action: 'ask_owner' }));
  await events.markOwnerNotified(pick.id);
  assert.equal(await events.askedRecently('-100888', '999999', 15), false, 'a held scan pick is about a post, not the chat');
  await h.query("UPDATE recruiter_assistant_events SET owner_notified_at = NOW() - INTERVAL '16 minutes'");
  assert.equal(await events.askedRecently('501', second.id, 15), false);
});
