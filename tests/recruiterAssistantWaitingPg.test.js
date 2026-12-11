'use strict';

/**
 * Recruiter Assistant waiting drafts against a real PostgreSQL (migration
 * 0126): a draft is reminded once after 15 minutes. Made-up ids.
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

test('older drafts of a conversation, or those the owner answered, are retired; openings, commands and other chats are not', { skip: skipWithoutPg() }, async (t) => {
  const { h, events, approvals } = await setup(t);
  const first = await waiting(h, events, { messageIds: ['7'] });
  const second = await waiting(h, events, { messageIds: ['8'] });
  const opener = await waiting(h, events, { source: 'scan', draft: { messages: ['Hello'], message_id: 12 } });
  const command = await waiting(h, events, { source: 'command', messageIds: [] });
  const other = await waiting(h, events, { chatId: '502', messageIds: ['7'] });
  const third = await waiting(h, events, { messageIds: ['9'] });
  const retired = await approvals.supersedeInChat('501', { newerThanId: third });
  assert.deepEqual(retired.map((e) => e.id).sort(), [first, second].sort());
  const status = async (id) => (await h.query('SELECT status FROM recruiter_assistant_events WHERE id = $1', [id])).rows[0].status;
  for (const id of [opener, command, other, third]) assert.equal(await status(id), 'awaiting');
  assert.deepEqual((await approvals.supersedeInChat('501', { ownerMessageId: '9' })).map((e) => e.id), [],
    'the owner wrote before message 9: the draft answering 9 stays');
  assert.deepEqual((await approvals.supersedeInChat('501', { ownerMessageId: '10' })).map((e) => e.id), [third]);
  assert.deepEqual(await approvals.supersedeInChat('501', {}), [], 'nothing without a reason');
});

test('a HIRING post prepared from the chat is never retired by a newer decision', { skip: skipWithoutPg() }, async (t) => {
  const { h, events, approvals } = await setup(t);
  const post = await waiting(h, events, { action: 'post_hiring', messageIds: ['5'], draft: { hiring: { to: '-100777' } } });
  const newer = await waiting(h, events, { messageIds: ['9'] });
  assert.deepEqual(await approvals.supersedeInChat('501', { newerThanId: newer }), []);
  const status = (await h.query('SELECT status FROM recruiter_assistant_events WHERE id = $1', [post])).rows[0].status;
  assert.equal(status, 'awaiting');
});
