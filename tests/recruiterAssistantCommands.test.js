'use strict';

/**
 * Recruiter Assistant, 9 December 2026: the owner's command may write to a
 * recruiter (a draft that waits for ✅), and a HIRING post may leave out the
 * CPM or years nobody gave. Pure checks; made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('../services/recruiterAssistant/events');
const { noticeFor, sendPlan } = require('../lib/recruiterAssistant/messages');

const SETTINGS = { hiringChatId: '-100777' };

function hiringBody(caption) {
  return {
    eventKey: `h${Math.random().toString(36).slice(2, 9)}`, source: 'command', chatId: '501', outcome: 'decided',
    action: 'post_hiring', messageIds: ['5'],
    draft: {
      command: 'post what we have',
      hiring: {
        to: '-100777', from_chat: '501', groups: [[5]], caption, recruiter: { id: '42', name: 'Ali', username: 'rec_ali' },
      },
    },
  };
}

const LINK = '<a href="https://t.me/rec_ali">3rd party\'s referral</a>';

test('a HIRING caption may leave out the CPM or the years nobody gave, and nothing else', () => {
  const ok = [
    `Company driver - 80 CPM\n\nDOE JOHN\n3 yrs of exp\n\n${LINK}`,
    `Company driver\n\nDOE JOHN\n\n${LINK}`,
    `Company driver\n\nDOE JOHN\n4 yrs of exp\n\n${LINK}`,
    `Company driver - 75 CPM\n\nDOE JOHN\n\n${LINK}`,
  ];
  for (const caption of ok) assert.ok(validate(hiringBody(caption), 'auto', SETTINGS).draft.hiring, caption);
  for (const caption of [`Company driver\n\nDOE JOHN\ncall 555\n\n${LINK}`, `Company driver\nDOE JOHN\n${LINK}`]) {
    assert.throws(() => validate(hiringBody(caption), 'auto', SETTINGS), /hiring/, caption);
  }
});

test("the owner's message to a recruiter keeps the command and waits for ✅ in Ask and Auto", () => {
  const body = {
    eventKey: 'c1', source: 'command', chatId: '501', chatTitle: 'MrRight', outcome: 'decided', action: 'reply',
    messageIds: [], reason: 'ask the rest', draft: { messages: ['how much is he asking?'], command: 'ask the rest please' },
  };
  const event = { ...validate(body, 'auto', SETTINGS), mode: 'auto' };
  assert.equal(event.draft.command, 'ask the rest please');
  assert.equal(sendPlan(event, 85), 'ask', 'never sent by itself');
  assert.equal(sendPlan({ ...event, mode: 'ask' }, 85), 'ask');
  assert.equal(sendPlan({ ...event, mode: 'shadow' }, 85), 'none');
  assert.equal(sendPlan({ ...event, draft: { messages: [] } }, 85), 'none');
  const notice = noticeFor(event, { autoMinConfidence: 85 });
  assert.match(notice, /send this\?/);
  assert.match(notice, /Your command: ask the rest please/);
  assert.doesNotMatch(notice, /Not sure enough/);
});
