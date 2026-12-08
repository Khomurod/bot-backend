'use strict';

/**
 * The owner's conversation with the assistant against a real PostgreSQL
 * (migration 0118): a message is claimed once and answered once; a proposal
 * is decided once and a day-old one expires instead of applying.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

const ALL_MIGRATIONS = allMigrationsSql();
const MIGRATION = fs.readFileSync(
  path.join(__dirname, '..', 'database', 'migrations', '0118_recruiter_assistant_messages.sql'), 'utf8',
);

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: ALL_MIGRATIONS });
  const layer = h.loadDataLayer(['recruiterAssistant/messages', 'pool']);
  return { h, messages: layer['recruiterAssistant/messages'] };
}

test('a message is claimed once and answered once', { skip: skipWithoutPg() }, async (t) => {
  const { h, messages } = await setup(t);
  await h.query(MIGRATION);
  const m = await messages.addOwnerMessage('bot', 'what is new?');
  assert.equal(m.status, 'pending');
  assert.deepEqual((await messages.claimPending(3)).map((x) => x.id), [m.id]);
  assert.deepEqual(await messages.claimPending(3), []);
  const a = await messages.answer(m.id, 'Nothing new.', null);
  assert.equal(a.replyTo, m.id);
  assert.equal(await messages.answer(m.id, 'Again', null), null);
  assert.deepEqual((await messages.recent(10)).map((x) => x.role), ['owner', 'assistant']);
});

test('a proposal is decided once; a day-old one expires', { skip: skipWithoutPg() }, async (t) => {
  const { h, messages } = await setup(t);
  const m = await messages.addOwnerMessage('page', 'limit 25');
  await messages.claimPending(3);
  const a = await messages.answer(m.id, 'Press ✅.', { summary: 's', settings: { dailyBudgetUsd: 25 } });
  assert.equal(a.proposalStatus, 'proposed');
  assert.equal((await messages.decideProposal(a.id, true)).proposalStatus, 'applied');
  assert.equal(await messages.decideProposal(a.id, false), null);
  const m2 = await messages.addOwnerMessage('page', 'limit 30');
  await messages.claimPending(3);
  const old = await messages.answer(m2.id, 'Press ✅.', { summary: 's', settings: { dailyBudgetUsd: 30 } });
  await h.query("UPDATE recruiter_assistant_messages SET created_at = NOW() - INTERVAL '2 days' WHERE id = $1", [old.id]);
  assert.equal((await messages.decideProposal(old.id, true)).proposalStatus, 'expired');
  await assert.rejects(h.query("INSERT INTO recruiter_assistant_messages (channel, role, text) VALUES ('sms', 'owner', 'x')"), /check constraint/);
});
