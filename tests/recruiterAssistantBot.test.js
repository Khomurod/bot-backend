'use strict';

/**
 * Recruiter Assistant in the Wenze bot: `/recruiter` and its Pause / Resume
 * buttons answer the saved owner only, in a private chat; a stranger gets
 * nothing; a handler never throws. ORDER IS BEHAVIOUR: registered before the
 * anonymous-feedback flow (which eats private text) and the survey catch-all.
 * Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakePool, defaultRow } = require('./helpers/recruiterAssistantFakePool');

process.env.DATABASE_URL ||= 'postgresql://localhost:5432/unused_in_this_test';

const ROOT = path.resolve(__dirname, '..');
const fake = createFakePool();
const poolFile = require.resolve(path.resolve(ROOT, 'database/pool.js'));
require.cache[poolFile] = { id: poolFile, filename: poolFile, loaded: true, exports: fake };

const settingsStore = require('../database/recruiterAssistant/settings');
const control = require('../services/recruiterAssistant/ownerControl');
const { registerRecruiterAssistantHandlers } = require('../bot/handlers/recruiterAssistantHandlers');

test.beforeEach(() => {
  fake.db.row = { ...defaultRow(), mode: 'off', owner_telegram_id: '777' };
  settingsStore.invalidateCache();
});

test('registered before the anonymous-feedback flow and the survey catch-all', () => {
  const source = fs.readFileSync(path.join(ROOT, 'bot', 'bot.js'), 'utf8');
  const mine = source.indexOf('registerRecruiterAssistantHandlers(bot);');
  assert.ok(mine > 0);
  assert.ok(mine > source.indexOf('registerCreatorControlPanel(bot);'));
  assert.ok(mine < source.indexOf('registerAnonymousFeedbackHandlers(bot);'));
  assert.ok(mine < source.indexOf('registerSurveyCallbackHandlers(bot);'));
});

test('the owner gets the card in a private chat; a stranger or a group gets nothing', async () => {
  const card = await control.statusFor({ telegramUserId: 777, chatType: 'private' });
  assert.match(card.text, /Recruiter Assistant/);
  assert.equal(card.replyMarkup.inline_keyboard[0][0].callback_data, 'rast:p');
  assert.equal(await control.statusFor({ telegramUserId: 778, chatType: 'private' }), null);
  assert.equal(await control.statusFor({ telegramUserId: 777, chatType: 'supergroup' }), null);
});

test('pause and resume act only for the owner; pausing twice is still paused', async () => {
  assert.deepEqual(await control.press({ data: 'rast:p', telegramUserId: 9, chatType: 'private' }), { text: '' });
  assert.equal(fake.db.row.paused, false);
  const paused = await control.press({ data: 'rast:p', telegramUserId: 777, chatType: 'private' });
  assert.match(paused.text, /Paused/);
  assert.equal(fake.db.row.paused, true);
  assert.equal(paused.edit.replyMarkup.inline_keyboard[0][0].callback_data, 'rast:r');
  await control.press({ data: 'rast:p', telegramUserId: 777, chatType: 'private' });
  assert.equal(fake.db.row.paused, true);
  await control.press({ data: 'rast:r', telegramUserId: 777, chatType: 'private' });
  assert.equal(fake.db.row.paused, false);
  assert.deepEqual(await control.press({ data: 'rast:x', telegramUserId: 777, chatType: 'private' }), { text: '' });
});

test('the handlers never throw and always answer a press', async () => {
  const commands = {};
  const actions = [];
  const bot = {
    command: (name, fn) => { commands[name] = fn; },
    action: (pattern, fn) => actions.push({ pattern, fn }),
    on: () => {},
  };
  const broken = {
    CALLBACK_PATTERN: control.CALLBACK_PATTERN,
    statusFor: async () => { throw new Error('database down'); },
    press: async () => { throw new Error('database down'); },
  };
  registerRecruiterAssistantHandlers(bot, { control: broken });
  const replies = [];
  const answers = [];
  const errors = console.error;
  console.error = () => {};
  try {
    await commands.recruiter({ from: { id: 777 }, chat: { type: 'private' }, reply: async (t) => replies.push(t) });
    await actions[0].fn({
      from: { id: 777 }, chat: { type: 'private' }, callbackQuery: { data: 'rast:p' },
      editMessageText: async () => {}, answerCbQuery: async (t, o) => answers.push([t, o]),
    });
  } finally {
    console.error = errors;
  }
  assert.deepEqual(replies, []);
  assert.equal(answers.length, 1);
  assert.match(answers[0][0], /nothing changed/);
});

test('✅ / ✖ never throws, shows the new state on the notice and always answers', async () => {
  const actions = [];
  const bot = { command: () => {}, action: (pattern, fn) => actions.push({ pattern, fn }), on: () => {} };
  const fakeApprovals = {
    CALLBACK_PATTERN: /^rasd:(\d{1,18}):([yn])$/,
    press: async ({ data }) => (data.endsWith(':y') ? { text: 'Approved', status: 'approved' } : Promise.reject(new Error('db'))),
  };
  registerRecruiterAssistantHandlers(bot, { control: control, approvals: fakeApprovals });
  const approval = actions.find((a) => a.pattern.source.startsWith('^rasd'));
  assert.ok(approval, 'the ✅ / ✖ handler is registered');
  const edits = [];
  const answers = [];
  const ctx = (data) => ({
    from: { id: 777 }, chat: { type: 'private' },
    callbackQuery: { data, message: { message_id: 501, text: 'Recruiter Assistant: send this?\n• hi' } },
    editMessageText: async (t) => edits.push(t), answerCbQuery: async (t) => answers.push(t),
  });
  const errors = console.error;
  console.error = () => {};
  try {
    await approval.fn(ctx('rasd:5:y'));
    await approval.fn(ctx('rasd:5:n'));
  } finally {
    console.error = errors;
  }
  assert.match(edits[0], /Status: ✅ Approved: sending/);
  assert.equal(edits.length, 1, 'a failed press edits nothing');
  assert.deepEqual(answers, ['Approved', 'Something went wrong, so nothing changed.']);
});
