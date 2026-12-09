'use strict';

/**
 * Recruiter Assistant, 9 December 2026: the owner's command may write to a
 * recruiter (a draft that waits for ✅), and a HIRING caption is always the
 * whole template. Pure checks; made-up ids.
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

test('a HIRING caption is the whole template, every line always there (9 December 2026)', () => {
  assert.ok(validate(hiringBody(`Company driver - 80 CPM

DOE JOHN
3 yrs of exp

${LINK}`), 'auto', SETTINGS).draft.hiring);
  for (const caption of [
    `Company driver

DOE JOHN

${LINK}`,
    `Company driver

DOE JOHN
4 yrs of exp

${LINK}`,
    `Company driver - 75 CPM

DOE JOHN

${LINK}`,
    `Company driver - 80 CPM

DOE JOHN
call 555

${LINK}`,
  ]) {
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

test('a driver paid by percent: the pay line is the percentage (9 December 2026)', () => {
  const caption = ['Company driver - 30%', '', 'DOE JOHN', '9 yrs of exp', '', LINK].join('\n');
  assert.ok(validate(hiringBody(caption), 'auto', SETTINGS).draft.hiring);
  const bad = ['Company driver - 30 percent', '', 'DOE JOHN', '9 yrs of exp', '', LINK].join('\n');
  assert.throws(() => validate(hiringBody(bad), 'auto', SETTINGS), /hiring/);
});
