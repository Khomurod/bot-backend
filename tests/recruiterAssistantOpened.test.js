'use strict';

/**
 * Recruiter Assistant: chats it opened itself are kept when the opening is
 * sent (migration 0124), and a driver's phone for a HIRING card is accepted
 * only for the HIRING chat on the page, in one fixed form. Stores are fakes;
 * the SQL is in tests/recruiterAssistantOpenedPg.test.js. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { noticeFor } = require('../lib/recruiterAssistant/messages');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const opened = [];
let moved;
stub('database/recruiterAssistant/settings.js', { getSettings: async () => ({ autoMinConfidence: 85 }) });
stub('database/recruiterAssistant/approvals.js', {
  supersedeInChat: async () => [], finishSend: async () => moved });
stub('database/recruiterAssistant/openedChats.js', { noteOpened: async (chatId, eventId) => { opened.push([String(chatId), eventId]); } });
stub('services/recruiterAssistant/learning.js', { recordSent: async () => 0 });

const approvals = require('../services/recruiterAssistant/approvals');
const { validate } = require('../services/recruiterAssistant/events');

test('a sent opening keeps its chat to be read; a reply or a failed opening does not', async () => {
  moved = { id: '7', status: 'sent', draft: { message_id: 55, author_id: '601' } };
  assert.equal(await approvals.reportFromWorker('7', { outcome: 'sent' }), true);
  moved = { id: '8', status: 'sent', draft: { messages: ['hi'] } };
  await approvals.reportFromWorker('8', { outcome: 'sent' });
  moved = { id: '9', status: 'failed', draft: { message_id: 56, author_id: '602' } };
  await approvals.reportFromWorker('9', { outcome: 'failed' });
  assert.deepEqual(opened, [['601', 7]]);
});

test('a phone for a HIRING card: only for the HIRING chat on the page, only in the fixed form, said in the notice', () => {
  const body = (action) => ({
    eventKey: 'p1', source: 'chat', chatId: '501', outcome: 'decided', action: 'silent', messageIds: ['9'],
    draft: { messages: [], confidence: 95, actions: [action] },
  });
  const good = { type: 'add_phone', to: '-100777', card_id: 10, phone: '(313) 555-0142', driver: 'DOE JOHN' };
  const settings = { hiringChatId: '-100777' };
  assert.deepEqual(validate(body(good), 'auto', settings).draft.actions, [good]);
  assert.equal(validate(body({ ...good, to: '-100888' }), 'auto', settings).draft.actions, undefined);
  assert.equal(validate(body({ ...good, phone: '313-555-0142' }), 'auto', settings).draft.actions, undefined);
  assert.equal(validate(body(good), 'auto', { hiringChatId: null }).draft.actions, undefined);
  const notice = noticeFor({ mode: 'auto', outcome: 'decided', action: 'silent', chatTitle: 'Ali R', draft: { actions: [good], confidence: 95 } });
  assert.match(notice, /add the phone \(313\) 555-0142 to the HIRING card #10 \(DOE JOHN\)/);
});
