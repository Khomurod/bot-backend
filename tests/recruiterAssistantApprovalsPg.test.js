'use strict';

/**
 * Recruiter Assistant "Ask me first" against a real PostgreSQL: migration
 * 0116 applied twice, and every move of a draft is conditional — a second
 * press, a second claim or a second report changes nothing; an old draft
 * expires instead of being approved; an abandoned claim comes back as
 * failed, never as sendable. docs/architecture/recruiter-assistant.md.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

const ALL_MIGRATIONS = allMigrationsSql();
const MIGRATION = fs.readFileSync(
  path.join(__dirname, '..', 'database', 'migrations', '0116_recruiter_assistant_approvals.sql'), 'utf8',
);

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: ALL_MIGRATIONS });
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'recruiterAssistant/approvals', 'pool']);
  return { h, events: layer['recruiterAssistant/events'], approvals: layer['recruiterAssistant/approvals'] };
}

let seq = 0;
async function draft(events) {
  seq += 1;
  const { event } = await events.recordEvent({
    eventKey: `pg-${seq}`, mode: 'ask', source: 'chat', chatId: '-100555', chatTitle: 'R', messageIds: ['5'],
    outcome: 'decided', action: 'reply', draft: { messages: ['still available?'] }, reason: 'ok',
  });
  return event;
}

test('the migration applies twice and old rows read as recorded', { skip: skipWithoutPg() }, async (t) => {
  const { h, events } = await setup(t);
  await h.query(MIGRATION);
  const e = await draft(events);
  assert.equal(e.status, 'recorded');
  await assert.rejects(h.query("UPDATE recruiter_assistant_events SET status = 'posted'"), /check constraint/);
  await assert.rejects(h.query('UPDATE recruiter_assistant_settings SET hourly_send_cap = 500'), /check constraint/);
});

test('a draft is approved once, claimed once and reported once', { skip: skipWithoutPg() }, async (t) => {
  const { events, approvals } = await setup(t);
  const e = await draft(events);
  assert.equal((await approvals.markAwaiting(e.id, '777', 501)).status, 'awaiting');
  assert.equal(await approvals.markAwaiting(e.id, '777', 502), null, 'shown once');
  assert.equal((await approvals.decide(e.id, true, 120)).status, 'approved');
  assert.equal(await approvals.decide(e.id, false, 120), null, 'a second press changes nothing');
  const claimed = await approvals.claimApproved(3);
  assert.deepEqual(claimed.map((r) => r.id), [e.id]);
  assert.deepEqual(await approvals.claimApproved(3), [], 'claimed once');
  assert.equal((await approvals.finishSend(e.id, 'sent')).status, 'sent');
  assert.equal(await approvals.finishSend(e.id, 'failed', 'x'), null, 'reported once');
  assert.equal(await approvals.sentLastHour(), 1);
});

test('too old: a press expires it, and an unclaimed approval expires too', { skip: skipWithoutPg() }, async (t) => {
  const { h, events, approvals } = await setup(t);
  const old = await draft(events);
  await approvals.markAwaiting(old.id, '777', 601);
  await h.query("UPDATE recruiter_assistant_events SET created_at = NOW() - INTERVAL '3 hours' WHERE id = $1", [old.id]);
  assert.equal((await approvals.decide(old.id, true, 120)).status, 'expired');
  const approved = await draft(events);
  await approvals.markAwaiting(approved.id, '777', 602);
  await approvals.decide(approved.id, true, 120);
  await h.query("UPDATE recruiter_assistant_events SET decided_at = NOW() - INTERVAL '3 hours' WHERE id = $1", [approved.id]);
  assert.deepEqual((await approvals.expireOld(120)).map((r) => r.id), [approved.id]);
  assert.deepEqual(await approvals.claimApproved(3), []);
});

test('an abandoned claim comes back as failed, never sendable again', { skip: skipWithoutPg() }, async (t) => {
  const { h, events, approvals } = await setup(t);
  const e = await draft(events);
  await approvals.markAwaiting(e.id, '777', 701);
  await approvals.decide(e.id, true, 120);
  await approvals.claimApproved(1);
  await h.query("UPDATE recruiter_assistant_events SET claimed_at = NOW() - INTERVAL '20 minutes' WHERE id = $1", [e.id]);
  const failed = await approvals.failAbandoned(15);
  assert.deepEqual(failed.map((r) => [r.id, r.status]), [[e.id, 'failed']]);
  assert.deepEqual(await approvals.claimApproved(3), []);
});

test('stage 4: a sure decision is approved without ✅ once, says so, and is claimed like any approval', { skip: skipWithoutPg() }, async (t) => {
  const { h, events, approvals } = await setup(t);
  await h.query(fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', '0121_recruiter_assistant_auto.sql'), 'utf8'));
  const e = await draft(events);
  const moved = await approvals.approveAutomatically(e.id, '777', null);
  assert.equal(moved.status, 'approved');
  assert.equal(moved.autoApproved, true);
  assert.equal(moved.ownerMessageId, null);
  assert.equal(await approvals.approveAutomatically(e.id, '777', 9), null, 'only a just-recorded row moves');
  assert.deepEqual((await approvals.claimApproved(3)).map((x) => x.id), [e.id]);
  const recent = await events.listRecent(5);
  assert.equal(recent[0].autoApproved, true);
  const { rows } = await h.query('SELECT auto_min_confidence FROM recruiter_assistant_settings WHERE id = 1');
  assert.equal(rows[0].auto_min_confidence, 85);
  await assert.rejects(h.query('UPDATE recruiter_assistant_settings SET auto_min_confidence = 50'), /check constraint/);
});
