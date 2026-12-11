'use strict';

/**
 * Recruiter Assistant paid replay against a real PostgreSQL (migration 0128):
 * queued once, claimed once, finished once; cases found by their notice and
 * by a certainty band. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

test('a replay is claimed once and its cases are found by notice and by band', { skip: skipWithoutPg() }, async (t) => {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'recruiterAssistant/replays', 'pool']);
  const events = layer['recruiterAssistant/events'];
  const replays = layer['recruiterAssistant/replays'];
  const add = async (key, confidence, notice, source = 'chat') => {
    const { event } = await events.recordEvent({
      eventKey: key, mode: 'auto', source, chatId: '501', messageIds: ['7'], outcome: 'decided', action: 'reply',
      draft: { messages: ['ok'], confidence },
    });
    await h.query("UPDATE recruiter_assistant_events SET owner_message_id = $2, created_at = '2026-12-09T12:00:00Z' WHERE id = $1",
      [event.id, notice]);
    return event.id;
  };
  const a = await add('r1', 82, 1001);
  await add('r2', 90, 1002);
  await add('r3', 80, 1003, 'scan');
  assert.equal((await replays.findEvent({ notice: '1001' })).eventId, a);
  assert.equal(await replays.findEvent({ notice: '9999' }), null);
  await h.query("UPDATE recruiter_assistant_events SET chat_title = 'Rec' WHERE id = $1", [a]);
  assert.equal((await replays.findEventAt('2026-12-09T12:01:00Z', 'Rec')).eventId, a, 'the notice a minute after the event');
  assert.equal(await replays.findEventAt('2026-12-09T12:10:00Z', 'Rec'), null);
  assert.equal(await replays.findEventAt('2026-12-09T12:01:00Z', 'Other'), null);
  assert.deepEqual((await replays.band({ from: '2026-12-08', to: '2026-12-10', min: 80, max: 84 })).map((e) => e.eventId), [a]);
  const row = await replays.create([{ name: 'x', notice: '1001' }], 3, null);
  assert.equal((await replays.claim()).id, row.id);
  assert.equal(await replays.claim(), null, 'once');
  assert.equal((await replays.finish(row.id, { results: [{ name: 'x', outcome: 'pass' }], costUsd: 0.04 })).status, 'done');
  assert.equal(await replays.finish(row.id, { results: [], costUsd: 0 }), null, 'finished once');
});
