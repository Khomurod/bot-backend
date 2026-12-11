'use strict';

/**
 * The day so far for the owner's "today's report" (11 December 2026), against a real PostgreSQL:
 * sent, waiting for ✅, "Needs you", HIRING posts and Safety's answers passed on; yesterday's are
 * left out. Made-up chats.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

test("today's report counts only today and lists what waits", { skip: skipWithoutPg() }, async (t) => {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'recruiterAssistant/report', 'pool']);
  const events = layer['recruiterAssistant/events'];
  const report = layer['recruiterAssistant/report'];
  let n = 0;
  const add = async (chat, action, draft, set) => {
    n += 1;
    const { event } = await events.recordEvent({
      eventKey: `k${n}`, mode: 'auto', source: 'chat', chatId: '501', chatTitle: chat, messageIds: ['7'],
      outcome: 'decided', action, draft, reason: 'why',
    });
    await h.query(`UPDATE recruiter_assistant_events SET ${set} WHERE id = $1`, [event.id]);
    return event.id;
  };
  await add('Rec A', 'reply', { messages: ['ok'] }, "status = 'sent', sent_at = NOW()");
  await add('Rec A', 'reply', { messages: ['ok'] }, "status = 'sent', sent_at = NOW() - INTERVAL '3 days'");
  await add('HIRING', 'post_hiring', { messages: [], hiring: { to: '-100' } }, "status = 'sent', sent_at = NOW()");
  const waiting = await add('Rec B', 'reply', { messages: ['how many years?'] }, "status = 'awaiting'");
  await add('Rec C', 'ask_owner', { messages: [] }, 'owner_notified_at = NOW()');
  await add('Rec D', 'reply', { messages: ['gtg by safety'], relay: 'approved' }, "status = 'sent', sent_at = NOW()");
  const day = await report.today('UTC');
  assert.equal(day.sentCount, 2, 'today only, the HIRING post counted apart');
  assert.deepEqual(day.sentChats.sort(), ['Rec A', 'Rec D']);
  assert.equal(day.hiringPosts, 1);
  assert.equal(day.waitingCount, 1);
  assert.deepEqual(day.waiting.map((w) => [w.id, w.chat, w.words]), [[String(waiting), 'Rec B', 'how many years?']]);
  assert.deepEqual(day.needsYou.map((x) => x.chat), ['Rec C']);
  assert.deepEqual(day.safetyRelays, [{ chat: 'Rec D', relay: 'approved', status: 'sent' }]);
  assert.match(day.day, /^\d{4}-\d{2}-\d{2}$/);
});
