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

async function setStatus(h, id, status, notified = false) {
  await h.query(
    `UPDATE recruiter_assistant_events SET status = $2, owner_notified_at = CASE WHEN $3 THEN NOW() ELSE NULL END WHERE id = $1`,
    [id, status, notified],
  );
}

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
  const { event: expired } = await events.recordEvent(event());
  await setStatus(h, expired.id, 'expired', true);
  assert.equal(await events.findRecentOpener(query), null, 'an expired draft never went out (9 December 2026: a lead lost twice)');
  const { event: silentPick } = await events.recordEvent(event());
  assert.equal(await events.findRecentOpener(query), null, 'a pick the owner was never told about does not count');
  await setStatus(h, silentPick.id, 'failed');
  const { event: first } = await events.recordEvent(event());
  await setStatus(h, first.id, 'awaiting');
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

test('the openings sent to an author in the last days, newest first; a waiting or folded one and another author are not', { skip: skipWithoutPg() }, async (t) => {
  const { h, events } = await setup(t);
  assert.deepEqual(await events.recentOpenersTo('601', 7), []);
  const { event: first } = await events.recordEvent(event({ draft: { messages: ['Hello'], message_id: 40, author_id: '601' } }));
  await setStatus(h, first.id, 'sent');
  await events.recordEvent(event({ action: 'silent' }));
  const { event: other } = await events.recordEvent(event({ draft: { messages: ['Hello'], message_id: 41, author_id: '602', driver_key: 'ROE JANE' } }));
  await setStatus(h, other.id, 'sent');
  const { event: waiting } = await events.recordEvent(event({ draft: { messages: ['Hello'], message_id: 43, author_id: '601' } }));
  await setStatus(h, waiting.id, 'awaiting');
  const { event: second } = await events.recordEvent(event({ draft: { messages: ['Hello'], message_id: 42, author_id: '601', driver_key: 'DOE SAM' } }));
  await setStatus(h, second.id, 'sent');
  await h.query("UPDATE recruiter_assistant_events SET created_at = created_at - INTERVAL '1 minute' WHERE id = $1", [first.id]);
  const found = await events.recentOpenersTo('601', 7);
  assert.deepEqual(found.map((e) => [e.id, e.messageId, e.driverKey]), [[second.id, 42, 'DOE SAM'], [first.id, 40, null]]);
  await h.query("UPDATE recruiter_assistant_events SET created_at = NOW() - INTERVAL '8 days' WHERE id = $1", [first.id]);
  assert.deepEqual((await events.recentOpenersTo('601', 7)).map((e) => e.id), [second.id]);
  assert.deepEqual(await events.recentOpenersTo(null, 7), []);
});

test('the openings of a day are counted from midnight in the owner\'s zone: only those that go out', { skip: skipWithoutPg() }, async (t) => {
  const { h, events } = await setup(t);
  const zone = 'America/Chicago';
  assert.equal(await events.openersToday(zone), 0);
  for (const status of ['sent', 'approved', 'sending', 'awaiting', 'expired', 'rejected', 'failed', 'recorded']) {
    const { event: e } = await events.recordEvent(event());
    await setStatus(h, e.id, status);
  }
  assert.equal(await events.openersToday(zone), 3);
  const { event: reply } = await events.recordEvent(event({ source: 'chat', chatId: '501', draft: { messages: ['got you'] } }));
  await setStatus(h, reply.id, 'sent');
  assert.equal(await events.openersToday(zone), 3, 'a reply is no opening');
  await h.query(`UPDATE recruiter_assistant_events
                    SET created_at = (date_trunc('day', NOW() AT TIME ZONE $1) AT TIME ZONE $1) - INTERVAL '1 second'`, [zone]);
  assert.equal(await events.openersToday(zone), 0, 'yesterday does not count');
});
