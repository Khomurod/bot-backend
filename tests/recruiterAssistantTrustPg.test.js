'use strict';

/**
 * Recruiter Assistant against a real PostgreSQL (migration 0127): trust per
 * simple type, the draft a correction answers, the weekly digest made once,
 * and where the app built a HIRING post. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'recruiterAssistant/trust', 'recruiterAssistant/corrections',
    'recruiterAssistant/learning', 'pool']);
  return {
    h, events: layer['recruiterAssistant/events'], trust: layer['recruiterAssistant/trust'],
    corrections: layer['recruiterAssistant/corrections'], learning: layer['recruiterAssistant/learning'],
  };
}

test('five ✅ in a row, a ✖ starts again; only the simple types are counted', { skip: skipWithoutPg() }, async (t) => {
  const { trust } = await setup(t);
  for (let i = 0; i < 5; i += 1) await trust.approved('checking');
  await trust.approved('money');
  assert.deepEqual(await trust.streaks(), { checking: 5 });
  await trust.reset('checking', 'skipped with ✖');
  assert.deepEqual(await trust.streaks(), { checking: 0 });
});

test('the draft a correction answers: the newest unsent reply in the chat in the 3 hours before', { skip: skipWithoutPg() }, async (t) => {
  const { h, events, corrections } = await setup(t);
  const add = async (key, status, hoursAgo, chatId = '501') => {
    const { event } = await events.recordEvent({
      eventKey: key, mode: 'ask', source: 'chat', chatId, messageIds: ['7'], outcome: 'decided', action: 'reply',
      draft: { messages: [key], reply_type: 'checking' },
    });
    await h.query(`UPDATE recruiter_assistant_events SET status = $2, created_at = NOW() - make_interval(hours => $3::int)
                    WHERE id = $1`, [event.id, status, hoursAgo]);
    return event.id;
  };
  await add('too-old', 'stale', 5);
  const stale = await add('stale', 'stale', 2);
  await add('other-chat', 'awaiting', 0, '502');
  const before = new Date(Date.now() - 30 * 60000).toISOString();
  const found = await corrections.draftBefore('501', before);
  assert.equal(found.id, stale);
  assert.equal(found.draft.messages[0], 'stale');
  await add('sent', 'sent', 0);
  // A minute ahead: the database's NOW() and this process's clock may differ by a few milliseconds.
  assert.equal(await corrections.draftBefore('501', new Date(Date.now() + 60000).toISOString()), null,
    'the newest draft went out: the owner followed it, no correction');
  const c = { chatId: '501', ownerMessageId: '11', eventId: stale, replyType: 'checking', saidAt: new Date().toISOString(),
    situation: 'how much?', appDraft: 'stale', ownerReply: 'did he do SAP?' };
  assert.equal(await corrections.add(c), true);
  assert.equal(await corrections.add(c), false, 'once per answer');
  assert.equal((await corrections.list())[0].ownerReply, 'did he do SAP?');
  assert.equal(await corrections.markDigest('2026-12-07', 1), true);
  assert.equal(await corrections.markDigest('2026-12-07', 1), false);
  assert.equal(await corrections.digestMade('2026-12-07'), true);
});

test('where the app built a HIRING post is found by the card it put in the HIRING chat', { skip: skipWithoutPg() }, async (t) => {
  const { events, learning } = await setup(t);
  const { event } = await events.recordEvent({
    eventKey: 'hs-1', mode: 'auto', source: 'chat', chatId: '501', messageIds: ['5'], outcome: 'decided', action: 'post_hiring',
    draft: { hiring: { to: '-100777', from_chat: '501', groups: [[5, 6]] } },
  });
  await learning.recordSentIds(event.id, [{ chatId: '-100777', messageId: '40' }, { chatId: '-100777', messageId: '41' }]);
  assert.deepEqual(await events.hiringSource('-100777', '41'), { chatId: '501', messageIds: ['5', '6'] });
  assert.equal(await events.hiringSource('-100777', '99'), null);
});
