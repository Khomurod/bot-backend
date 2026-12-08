'use strict';

/**
 * Recruiter Assistant: the pure rules (lib/recruiterAssistant/). What a
 * setting may be, when the worker may run, and what the owner reads.
 * docs/architecture/recruiter-assistant.md. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../lib/recruiterAssistant/settingsRules');
const { noticeFor, statusText, scheduleLine } = require('../lib/recruiterAssistant/messages');

const DAY = { from: '06:00', to: '21:00' };
const WEEK = Object.fromEntries(rules.DAYS.map((d) => [d, DAY]));

test('Off, Shadow, Ask me first and Auto are accepted; the Auto confidence bar is 70 to 100', () => {
  assert.deepEqual(rules.validatePatch({ mode: 'shadow' }).values, { mode: 'shadow' });
  assert.deepEqual(rules.validatePatch({ mode: 'ask' }).values, { mode: 'ask' });
  assert.deepEqual(rules.validatePatch({ mode: 'auto' }).values, { mode: 'auto' });
  assert.equal(rules.validatePatch({ autoMinConfidence: 90 }).values.autoMinConfidence, 90);
  assert.match(rules.validatePatch({ autoMinConfidence: 60 }).error, /between 70 and 100/);
  assert.match(rules.validatePatch({ autoMinConfidence: 85.5 }).error, /How sure it must be to send by itself/);
  assert.equal(rules.validatePatch({ hourlySendCap: 20 }).values.hourlySendCap, 20);
  assert.match(rules.validatePatch({ hourlySendCap: 61 }).error, /between 1 and 60/);
  assert.match(rules.validatePatch({ approvalMinutes: 5 }).error, /between 10 and 1440/);
  assert.equal(rules.validatePatch({ mode: 'send_everything' }).error, 'Unknown mode.');
});

test('the schedule: one window a day, start before end, a closed day is null', () => {
  const ok = rules.validatePatch({ schedule: { ...WEEK, sun: null } });
  assert.equal(ok.error, undefined);
  assert.equal(ok.values.schedule.sun, null);
  assert.match(rules.validatePatch({ schedule: { ...WEEK, mon: { from: '21:00', to: '06:00' } } }).error, /before the end/);
  assert.match(rules.validatePatch({ schedule: { ...WEEK, tue: { from: '6', to: '21:00' } } }).error, /look like 06:00/);
  assert.match(rules.validatePatch({ schedule: 'always' }).error, /each day/);
});

test('chat ids stay text (no 64-bit rounding), are de-duplicated and checked', () => {
  const big = '-1009999999999';
  assert.deepEqual(rules.validatePatch({ scanChatIds: `${big}\n${big}, -100123` }).values.scanChatIds, [big, '-100123']);
  assert.match(rules.validatePatch({ watchChatIds: ['12x'] }).error, /not a Telegram chat id/);
  assert.match(rules.validatePatch({ watchChatIds: Array.from({ length: 51 }, (_, i) => String(i + 1)) }).error, /at most 50/);
});

test('numbers have limits; the model must be one of the list; the zone must exist', () => {
  assert.match(rules.validatePatch({ dailyBudgetUsd: 0 }).error, /between 1 and 100/);
  assert.match(rules.validatePatch({ maxCpm: 200 }).error, /between 40 and 150/);
  assert.match(rules.validatePatch({ scanIntervalMinutes: 2.5 }).error, /must be a number/);
  assert.equal(rules.validatePatch({ minExperienceYears: 1.5 }).values.minExperienceYears, 1.5);
  assert.equal(rules.validatePatch({ maxFeeUsd: 700 }).values.maxFeeUsd, 700);
  assert.match(rules.validatePatch({ maxFeeUsd: 9000 }).error, /between 0 and 5000/);
  assert.equal(rules.validatePatch({ maxPercentPay: 0 }).values.maxPercentPay, 0);
  assert.match(rules.validatePatch({ maxPercentPay: 60 }).error, /between 0 and 50/);
  assert.match(rules.validatePatch({ model: 'gpt-5' }).error, /listed Claude models/);
  assert.match(rules.validatePatch({ timezone: 'Mars/Base' }).error, /Unknown time zone/);
  assert.match(rules.validatePatch({ ownerTelegramId: '-100123' }).error, /user id/);
  assert.equal(rules.validatePatch({ ownerTelegramId: '' }).values.ownerTelegramId, null);
});

test('the worker may run only with owner, credentials, rules and something to read', () => {
  const ready = {
    ownerTelegramId: '1', ownerVerifiedAt: new Date(), rulesText: 'rules', scanChatIds: ['-100123'], watchChatIds: [],
    credentials: { telegramApiId: true, telegramApiHash: true, telegramSession: true, anthropicKey: true, unreadable: false },
  };
  assert.deepEqual(rules.missingToRun(ready), []);
  assert.equal(rules.missingToRun({ ...ready, ownerVerifiedAt: null }).length, 1);
  assert.equal(rules.missingToRun({ ...ready, rulesText: '  ' }).length, 1);
  assert.equal(rules.missingToRun({ ...ready, scanChatIds: [] }).length, 1);
  assert.equal(rules.missingToRun({ ...ready, scanChatIds: [], watchFolderId: 5 }).length, 0);
  assert.equal(rules.missingToRun({ ...ready, credentials: { ...ready.credentials, anthropicKey: false } }).length, 1);
  assert.equal(rules.missingToRun({ ...ready, credentials: { ...ready.credentials, unreadable: true } }).length, 1);
});

test('the owner hears about drafts and questions, not silence or filter summaries', () => {
  const draft = {
    outcome: 'decided', action: 'reply', mode: 'shadow', chatTitle: 'Recruiter A',
    draft: { messages: ['Hello', 'still available?'] }, reason: 'fits every rule',
  };
  const text = noticeFor(draft);
  assert.match(text, /shadow: nothing was sent/);
  assert.match(text, /• still available\?/);
  assert.equal(noticeFor({ ...draft, action: 'silent' }), null);
  assert.equal(noticeFor({ ...draft, outcome: 'filtered', action: null }), null);
  // With drafts switched off, a question that needs the owner still comes.
  assert.equal(noticeFor(draft, { notifyDrafts: false }), null);
  assert.match(noticeFor({ ...draft, action: 'ask_owner' }, { notifyDrafts: false }), /Needs you/);
  assert.match(noticeFor({ outcome: 'budget_reached', reason: 'The daily limit of $5 is reached' }), /daily limit/);
});

test('the status card and the schedule line, with no long dash anywhere', () => {
  assert.equal(scheduleLine(WEEK), 'every day 06:00-21:00');
  assert.match(scheduleLine({ ...WEEK, sun: null }), /Sun off/);
  const card = statusText(
    { mode: 'shadow', paused: true, schedule: WEEK, timezone: 'America/Chicago', model: 'claude-sonnet-5-5', dailyBudgetUsd: 5 },
    { running: true, lastHeartbeatAt: new Date() },
    1.234,
  );
  assert.match(card, /\(PAUSED\)/);
  assert.match(card, /Spent today: \$1\.23 of \$5\.00/);
  assert.ok(!card.includes('—') && !noticeFor({ outcome: 'decided', action: 'reply', mode: 'shadow', draft: { messages: ['x'] } }).includes('—'));
});

test('contacts: a name and a Telegram id each, at most 30, never twice', () => {
  const ok = rules.validatePatch({ contacts: [{ name: ' Dispatch John ', chatId: '123456789' }, { name: 'Ops group', chatId: '-1001234' }] });
  assert.deepEqual(ok.values.contacts, [{ name: 'Dispatch John', chatId: '123456789' }, { name: 'Ops group', chatId: '-1001234' }]);
  assert.match(rules.validatePatch({ contacts: [{ name: '', chatId: '1' }] }).error, /needs a name/);
  assert.match(rules.validatePatch({ contacts: [{ name: 'X', chatId: 'abc' }] }).error, /must be digits/);
  assert.match(rules.validatePatch({ contacts: [{ name: 'X', chatId: '1' }, { name: 'x', chatId: '2' }] }).error, /listed twice/);
  assert.match(rules.validatePatch({ contacts: 'John' }).error, /must be a list/);
});

test('a decision that acts elsewhere is shown, waits for ✅ in Ask me first, and never asks when held', () => {
  const event = {
    mode: 'ask', outcome: 'decided', action: 'silent', chatTitle: 'HIRING', reason: 'standing order',
    draft: { actions: [{ type: 'forward', to: '424242', from_chat: '-100', message_ids: [1, 2] }] },
  };
  assert.equal(require('../lib/recruiterAssistant/messages').needsApproval(event), true);
  assert.match(noticeFor(event), /forward 2 message\(s\) to 424242/);
  assert.equal(require('../lib/recruiterAssistant/messages').needsApproval({ ...event, action: 'ask_owner' }), false);
  assert.equal(noticeFor({ ...event, draft: {} }), null, 'a silent decision with nothing to do is not told');
});
