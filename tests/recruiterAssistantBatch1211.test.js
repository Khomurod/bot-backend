'use strict';

/**
 * Recruiter Assistant, 11 December 2026: a HIRING post prepared from a
 * conversation always waits for the owner's ✅, and documents for a driver
 * already in HIRING go under his card only in the HIRING chat on the page.
 * Pure checks; made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('../services/recruiterAssistant/events');
const { noticeFor, sendPlan } = require('../lib/recruiterAssistant/messages');

const SETTINGS = { hiringChatId: '-100777' };
const LINK = '<a href="https://t.me/rec_ali">3rd party\'s referral</a>';

test('a HIRING post from a conversation waits for ✅ in Ask and Auto, never by itself', () => {
  const body = {
    eventKey: 'h1', source: 'chat', chatId: '501', outcome: 'decided', action: 'post_hiring', messageIds: ['5'],
    draft: { command: 'From the chat with Rec', hiring: {
      to: '-100777', from_chat: '501', groups: [[5, 6]], recruiter: { id: '42', name: 'Rec', username: 'rec_ali' },
      caption: ['Company driver - 80 CPM', '', 'DOE JOHN', '5 yrs of exp', '', LINK].join('\n'),
    } },
  };
  const event = { ...validate(body, 'auto', SETTINGS), mode: 'auto' };
  assert.ok(event.draft.hiring);
  assert.equal(sendPlan(event, 85), 'ask');
  assert.equal(sendPlan({ ...event, mode: 'shadow' }, 85), 'none');
  assert.match(noticeFor(event, { autoMinConfidence: 85 }), /post this to HIRING\?/);
});

test('documents for a driver already in HIRING: only to the HIRING chat, from a chat id, at most 10', () => {
  const body = (action) => ({
    eventKey: 'd1', source: 'chat', chatId: '501', outcome: 'decided', action: 'silent', messageIds: ['9'],
    draft: { messages: [], held_by: ['documents for a HIRING post: your ✅ first'], actions: [action] },
  });
  const good = { type: 'add_docs', to: '-100777', card_id: 30, from_chat: '501', message_ids: [7, 8], driver: 'DOE JOHN' };
  assert.deepEqual(validate(body(good), 'auto', SETTINGS).draft.actions, [good]);
  for (const bad of [{ ...good, to: '-100888' }, { ...good, card_id: 0 }, { ...good, message_ids: [] },
    { ...good, message_ids: Array.from({ length: 11 }, (_, i) => i + 1) }, { ...good, from_chat: 'abc' }]) {
    assert.equal(validate(body(bad), 'auto', SETTINGS).draft.actions, undefined);
  }
  const event = { ...validate(body(good), 'auto', SETTINGS), mode: 'auto' };
  assert.equal(sendPlan(event, 85), 'ask', 'held: the owner decides');
  assert.match(noticeFor(event, { autoMinConfidence: 85 }), /post 2 document\(s\) under the HIRING card #30 \(DOE JOHN\)/);
});
