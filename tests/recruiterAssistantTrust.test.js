'use strict';

/**
 * Recruiter Assistant, 11 December 2026 ("Yes, next batch"): a simple reply
 * goes by itself at 80%, at 70% after five ✅ in a row; corrections; the weekly
 * digest; a Safety relay in the hub's checks. Pure; made-up ids and words.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const trust = require('../lib/recruiterAssistant/trust');
const { isCorrection } = require('../lib/recruiterAssistant/corrections');
const { sendPlan, noticeFor, statusText } = require('../lib/recruiterAssistant/messages');
const { validate } = require('../services/recruiterAssistant/events');
const { cleanPatterns, localWeek } = require('../services/recruiterAssistant/digest');
const { noteCorrections } = require('../services/recruiterAssistant/learning');

const reply = (messages, replyType, over = {}) => ({
  source: 'chat', action: 'reply', outcome: 'decided', mode: 'auto', chatTitle: 'Rec',
  draft: { messages, reply_type: replyType, confidence: 82 }, ...over,
});

test('the simple types go at 80%, trusted at 70%; money, terms and words that are not simple keep the setting', () => {
  assert.equal(trust.autoMinFor(reply(['how much are you selling him for?'], 'price_question'), 85), 80);
  assert.equal(trust.autoMinFor(reply(['the newest we have 2023 FRHT'], 'truck_year'), 85), 80);
  assert.equal(trust.autoMinFor(reply(['checking'], 'checking'), 85, { checking: 5 }), 70);
  assert.equal(trust.autoMinFor(reply(['checking'], 'checking'), 85, { checking: 4 }), 80);
  for (const [messages, type] of [[['we pay 80 cpm'], 'price_question'], [['got you, 2 yrs ok'], 'acknowledge'],
    [['sorry, declined by safety'], 'acknowledge'], [['got you'], 'money'], [['send mvr and psp pls'], 'documents_request']]) {
    assert.equal(trust.autoMinFor(reply(messages, type), 85), null, messages[0]);
  }
  assert.equal(trust.autoMinFor(reply(['got you'], 'acknowledge', { source: 'scan' }), 85), null, 'an opening keeps the setting');
  assert.equal(trust.autoMinFor(reply(['got you'], 'acknowledge'), 75), null, 'never above a lower setting');
});

test('the hub sets the lower bar itself: an auto_min from the worker is dropped, a relay and its reply_to are kept', () => {
  const body = {
    eventKey: 't1', source: 'chat', chatId: '501', outcome: 'decided', action: 'reply', messageIds: ['9'],
    draft: { messages: ['gtg by safety'], confidence: 100, reply_type: 'hiring', relay: 'approved', reply_to: 7, auto_min: 50 },
  };
  const event = validate(body, 'auto');
  assert.deepEqual(event.draft, { messages: ['gtg by safety'], confidence: 100, reply_type: 'hiring', relay: 'approved', reply_to: 7 });
  const plain = validate({ ...body, draft: { messages: ['ok'], reply_to: 7, reply_type: 'nonsense' } }, 'auto');
  assert.deepEqual(plain.draft, { messages: ['ok'] }, 'reply_to only with a relay');
});

test('sendPlan: 82% goes by itself with the hub\'s 80, waits without it; the notice says the bar it needs', () => {
  const marked = { ...reply(['checking'], 'checking'), draft: { messages: ['checking'], confidence: 82, auto_min: 80 } };
  assert.equal(sendPlan(marked, 85), 'auto');
  const unmarked = reply(['checking'], 'checking');
  assert.equal(sendPlan(unmarked, 85), 'ask');
  assert.match(noticeFor({ ...marked, draft: { ...marked.draft, confidence: 75 } }, { autoMinConfidence: 85 }), /it needs 80%/);
  assert.equal(sendPlan({ ...marked, draft: { ...marked.draft, auto_min: 40 } }, 85), 'ask', 'never below 70');
});

test('/recruiter shows the trust line in mode auto only', () => {
  const settings = { mode: 'auto', timezone: 'America/Chicago', model: 'm', dailyBudgetUsd: 5, schedule: null };
  const text = statusText(settings, { running: true, lastHeartbeatAt: 'x' }, 0, { checking: 5, acknowledge: 2 });
  assert.match(text, /Simple replies: by itself at 80%\+; "got you" \/ greeting 2\/5, "checking" trusted \(70%\+\)/);
  assert.doesNotMatch(statusText({ ...settings, mode: 'ask' }, {}, 0, { checking: 5 }), /Simple replies/);
});

test('a correction is an answer that says something else; the same words typed again are not', () => {
  assert.equal(isCorrection(['80 cpm'], 'did he do SAP? dry van ok?'), true);
  assert.equal(isCorrection(['got you, checking'], 'got you checking'), false);
  assert.equal(isCorrection(["to'g'ri kelmadi"], 'to‘g‘ri kelmadi'), false, 'Uzbek marks alike');
});

test('corrections are kept for answers of the last two weeks, and that type\'s trust starts again', async () => {
  const added = [];
  const resets = [];
  const stores = {
    corrections: {
      draftBefore: async (chatId) => (chatId === '501' ? { id: '9', draft: { messages: ['80 cpm'], reply_type: 'checking' } } : null),
      add: async (c) => { added.push(c); return true; },
    },
    trust: { reset: async (type, why) => resets.push([type, why]) },
  };
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 20 * 86400000).toISOString();
  const pairs = [
    { chatId: '501', ownerMessageId: '11', saidAt: now, recruiterText: 'how much?', ownerReply: 'did he do SAP?' },
    { chatId: '501', ownerMessageId: '12', saidAt: old, recruiterText: 'how much?', ownerReply: 'did he do SAP?' },
    { chatId: '502', ownerMessageId: '13', saidAt: now, recruiterText: 'hi', ownerReply: 'hello' },
  ];
  assert.equal(await noteCorrections(pairs, stores), 1);
  assert.equal(added[0].appDraft, '80 cpm');
  assert.deepEqual(resets, [['checking', 'you answered differently']]);
});

test('the weekly digest keeps patterns seen 3+ times, at most three, and its week starts on Monday in the owner\'s zone', () => {
  const list = [
    { pattern: 'asks SAP and dry van before the price', times: 4, rule: 'Ask SAP and dry van first.' },
    { pattern: 'twice only', times: 2, rule: 'x' }, { pattern: 'no rule', times: 5, rule: '' },
  ];
  assert.deepEqual(cleanPatterns(list).map((p) => p.times), [4]);
  assert.equal(cleanPatterns(Array.from({ length: 5 }, () => list[0])).length, 3);
  assert.deepEqual(localWeek(new Date('2026-12-11T15:00:00Z'), 'America/Chicago'), { weekStart: '2026-12-07', hour: 9 });
  assert.equal(localWeek(new Date('2026-12-14T03:00:00Z'), 'America/Chicago').weekStart, '2026-12-07', 'Sunday night');
});
