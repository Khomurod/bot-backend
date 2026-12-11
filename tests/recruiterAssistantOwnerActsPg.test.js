'use strict';

/**
 * What the owner may act on in words (11 December 2026), against a real PostgreSQL: the drafts
 * waiting for ✅, the messages the app sent (from `sent_message_ids`), whether a message was sent
 * by the app, and a rewritten draft approved once. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

test('waiting drafts, messages the app sent, and an edit approved once', { skip: skipWithoutPg() }, async (t) => {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'recruiterAssistant/ownerActs', 'pool']);
  const events = layer['recruiterAssistant/events'];
  const acts = layer['recruiterAssistant/ownerActs'];
  let n = 0;
  const add = async (chat, draft, set, sent = null) => {
    n += 1;
    const { event } = await events.recordEvent({
      eventKey: `o${n}`, mode: 'ask', source: 'chat', chatId: '501', chatTitle: chat, messageIds: ['7'],
      outcome: 'decided', action: 'reply', draft,
    });
    await h.query(`UPDATE recruiter_assistant_events SET ${set}, sent_message_ids = $2::jsonb WHERE id = $1`,
      [event.id, sent ? JSON.stringify(sent) : null]);
    return String(event.id);
  };
  const waiting = await add('Rec A', { messages: ['how many years?'] }, "status = 'awaiting'");
  await add('Rec B', { messages: ['gtg bro'] }, "status = 'sent', sent_at = NOW()", [{ chatId: '501', messageId: '900' }]);
  await add('Rec B', { messages: ['old'] }, "status = 'sent', sent_at = NOW() - INTERVAL '5 days'", [{ chatId: '501', messageId: '800' }]);
  await add('Rec C', { hiring: { to: '-100' } }, "status = 'awaiting'");

  assert.deepEqual((await acts.waiting()).map((d) => [d.chat, d.messages, d.hiring]),
    [['Rec C', [], true], ['Rec A', ['how many years?'], false]]);
  assert.deepEqual((await acts.recentSent()).map((s) => [s.ref, s.chat, s.words]), [['501:900', 'Rec B', 'gtg bro']],
    'two days back only');
  assert.equal(await acts.allSentByApp('501', ['900']), true);
  assert.equal(await acts.allSentByApp('501', ['800', '900']), true, 'an older message the app sent still counts');
  assert.equal(await acts.allSentByApp('501', ['900', '901']), false, 'one typed by the owner: not all');
  assert.equal(await acts.allSentByApp('502', ['900']), false, 'another chat');

  assert.equal(await acts.editAndApprove(waiting, ['how many yrs?'], 120), waiting);
  assert.equal(await acts.editAndApprove(waiting, ['again'], 120), null, 'once');
  const { rows } = await h.query('SELECT status, draft FROM recruiter_assistant_events WHERE id = $1', [waiting]);
  assert.equal(rows[0].status, 'approved');
  assert.deepEqual(rows[0].draft.messages, ['how many yrs?']);
  assert.equal(rows[0].draft.edited_by_owner, true);
});
