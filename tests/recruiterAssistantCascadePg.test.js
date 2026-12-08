'use strict';

/**
 * Recruiter Assistant, cheapest first, against a real PostgreSQL (migration
 * 0122): the trial switch is stored, and the 7-day stats add up — per final
 * model, where the cascade settled, and the trial's estimate (Haiku, plus the
 * chosen model only where Haiku would not have settled). Made-up numbers.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

const MIGRATION = fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', '0122_recruiter_assistant_cascade.sql'), 'utf8');

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  await h.query(MIGRATION); // twice: idempotent
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'pool']);
  return { h, events: layer['recruiterAssistant/events'] };
}

let seq = 0;
function event(model, costUsd, draft) {
  seq += 1;
  return {
    eventKey: `pg-c-${seq}`, mode: 'shadow', source: 'chat', chatId: '501', messageIds: ['5'],
    outcome: 'decided', action: 'reply', draft, model, costUsd,
  };
}

test('the trial switch is stored and off by default', { skip: skipWithoutPg() }, async (t) => {
  const { h } = await setup(t);
  assert.equal((await h.query('SELECT cascade_trial FROM recruiter_assistant_settings WHERE id = 1')).rows[0].cascade_trial, false);
});

test('the 7-day stats: per model, where the cascade settled, and the trial estimate', { skip: skipWithoutPg() }, async (t) => {
  const { events } = await setup(t);
  const H = 'claude-haiku-5-5';
  const S = 'claude-sonnet-5-5';
  // Trial on Sonnet: Haiku would have settled (and agreed) once, not the second time.
  await events.recordEvent(event(S, 0.011, { messages: ['a'], trial: { model: H, stands: true, agrees: true, costUsd: 0.001 } }));
  await events.recordEvent(event(S, 0.021, { messages: ['b'], trial: { model: H, stands: false, agrees: false, costUsd: 0.001 } }));
  // Cascade: settled at Haiku, and at Sonnet.
  await events.recordEvent(event(H, 0.001, { messages: ['c'], tiers: [{ model: H, costUsd: 0.001 }] }));
  await events.recordEvent(event(S, 0.006, { messages: ['d'], tiers: [{ model: H, costUsd: 0.001 }, { model: S, costUsd: 0.005 }] }));
  const s = await events.modelStats(7);
  assert.deepEqual(s.byModel.map((m) => [m.model, m.decisions]), [[S, 3], [H, 1]]);
  assert.deepEqual(s.cascade.map((c) => [c.tiers, c.decisions]), [[1, 1], [2, 1]]);
  assert.equal(s.trial.compared, 2);
  assert.equal(s.trial.haikuAlone, 1);
  assert.equal(s.trial.haikuAloneAgreed, 1);
  assert.ok(Math.abs(s.trial.haikuCostUsd - 0.002) < 1e-9);
  assert.ok(Math.abs(s.trial.chosenCostUsd - 0.030) < 1e-9);
  assert.ok(Math.abs(s.trial.estimatedCascadeCostUsd - 0.022) < 1e-9, 'Haiku 0.002 + Sonnet only where Haiku did not settle 0.020');
});
