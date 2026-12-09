'use strict';

/**
 * Recruiter Assistant waiting drafts against a real PostgreSQL (migration
 * 0126): a draft is reminded once after 15 minutes, and only a reply in a
 * conversation expires for a holding "checking". Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'recruiterAssistant/approvals', 'pool']);
  return { h, events: layer['recruiterAssistant/events'], approvals: layer['recruiterAssistant/approvals'] };
}

let n = 0;
async function waiting(h, events, over = {}, minutesAgo = 20, ownerMessageId = 300) {
  n += 1;
  const { event } = await events.recordEvent({
    eventKey: `wt-${n}`, mode: 'auto', source: 'chat', chatId: '501', messageIds: ['7'], outcome: 'decided',
    action: 'reply', draft: { messages: ['ok'] }, ...over,
  });
  await h.query(
    `UPDATE recruiter_assistant_events SET status = 'awaiting', owner_chat_id = 42, owner_message_id = $2,
            created_at = NOW() - make_interval(mins => $3::int) WHERE id = $1`,
    [event.id, ownerMessageId, minutesAgo],
  );
  return event.id;
}

test('a draft waiting 15 minutes is reminded once; a newer one, one waiting over an hour, one without a notice and an answered one are not', { skip: skipWithoutPg() }, async (t) => {
  const { h, events, approvals } = await setup(t);
  const old = await waiting(h, events);
  await waiting(h, events, {}, 5);
  await waiting(h, events, {}, 90);
  await waiting(h, events, {}, 20, null);
  const answered = await waiting(h, events);
  await h.query("UPDATE recruiter_assistant_events SET status = 'approved' WHERE id = $1", [answered]);
  assert.deepEqual((await approvals.dueForReminder(15, 60)).map((e) => e.id), [old]);
  assert.deepEqual(await approvals.dueForReminder(15, 60), [], 'once');
});

test('only a reply in a conversation waiting 30 minutes expires for "checking"', { skip: skipWithoutPg() }, async (t) => {
  const { h, events, approvals } = await setup(t);
  const reply = await waiting(h, events, {}, 31);
  await waiting(h, events, { source: 'scan', chatId: '-100777', draft: { messages: ['Hello'], message_id: 12 } }, 31);
  await waiting(h, events, { action: 'ask_owner' }, 31);
  await waiting(h, events, {}, 10);
  const expired = await approvals.expireForStall(30);
  assert.deepEqual(expired.map((e) => [e.id, e.status]), [[reply, 'expired']]);
  assert.deepEqual(await approvals.expireForStall(30), [], 'once');
});
