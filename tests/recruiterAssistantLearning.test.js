'use strict';

/**
 * Recruiter Assistant learning (migration 0120): /learn at the start or the
 * end of the owner's words is a lesson kept word for word, "/learn" alone
 * lists them and "/forget N" removes one — in the bot and on the page, with
 * the worker running or not; a lesson sent as a reply to a draft keeps that
 * draft; the worker's past-answer pairs and sent message ids are checked one
 * by one. Stores are in-memory fakes. Made-up words.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const learn = require('../lib/recruiterAssistant/learn');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const settings = { ownerTelegramId: '777', ownerVerifiedAt: new Date(), rulesText: 'Rule.', mode: 'shadow' };
const msgs = new Map();
let nextId = 1;
stub('database/recruiterAssistant/settings.js', { getSettings: async () => settings, RecruiterAssistantSettingsError: class extends Error {} });
stub('database/recruiterAssistant/events.js', { spentToday: async () => 0, listRecent: async () => [] });
stub('database/recruiterAssistant/messages.js', {
  addOwnerMessage: async (channel, text) => { const m = { id: String(nextId++), channel, role: 'owner', text, status: 'pending' }; msgs.set(m.id, m); return { ...m }; },
  answerDirectly: async (id, text, status = 'failed') => {
    msgs.get(id).status = status;
    const m = { id: String(nextId++), channel: msgs.get(id).channel, role: 'assistant', text };
    msgs.set(m.id, m);
    return { ...m };
  },
  setBotMessageId: async () => {},
});
const lessons = [];
const store = {
  addLesson: async (source, text, context) => {
    const l = { id: String(lessons.length + 1), source, text, context, active: true, createdAt: new Date('2026-12-08T10:00:00Z') };
    lessons.push(l);
    return l;
  },
  activeLessons: async () => lessons.filter((l) => l.active),
  removeLesson: async (id) => { const l = lessons.find((x) => x.id === String(id) && x.active); if (l) l.active = false; return Boolean(l); },
  recordSentIds: async (id, sent) => { store.recorded = { id, sent }; },
};
stub('database/recruiterAssistant/learning.js', store);
stub('services/recruiterAssistant/worker.js', { workerStatus: () => ({ running: false }) });

const learning = require('../services/recruiterAssistant/learning');
const conversation = require('../services/recruiterAssistant/conversation');

const sent = [];
const telegram = { sendMessage: async (chat, text) => { sent.push({ chat, text }); return { message_id: 1 }; } };

test.beforeEach(() => { lessons.length = 0; msgs.clear(); sent.length = 0; });

test('/learn at the start or the end is a lesson; alone it lists; /forget N removes', () => {
  assert.deepEqual(learn.parseTeaching('/learn never call a recruiter bro'), { kind: 'learn', lesson: 'never call a recruiter bro' });
  assert.deepEqual(learn.parseTeaching('Не пиши про деньги первым /learn'), { kind: 'learn', lesson: 'Не пиши про деньги первым' });
  assert.deepEqual(learn.parseTeaching('/learn@WenzeBot ask for the MVR first'), { kind: 'learn', lesson: 'ask for the MVR first' });
  assert.deepEqual(learn.parseTeaching('  /LEARN\nline one\nline two '), { kind: 'learn', lesson: 'line one\nline two' });
  assert.deepEqual(learn.parseTeaching('/learn'), { kind: 'list' });
  assert.deepEqual(learn.parseTeaching('/forget 3'), { kind: 'forget', id: '3' });
  assert.deepEqual(learn.parseTeaching('/forget #12'), { kind: 'forget', id: '12' });
  assert.deepEqual(learn.parseTeaching('/forget'), { kind: 'forget', id: null });
  for (const words of ['what did you /learn today?', '/learning plan', 'pause until 6', '/recruiter', '/forget it', '']) {
    assert.equal(learn.parseTeaching(words), null, words);
  }
});

test('the lessons for the model: oldest first, the newer wins, the draft quoted', () => {
  const text = learn.lessonsPromptText([
    { id: '1', text: 'no bro', createdAt: '2026-12-01T00:00:00Z' },
    { id: '2', text: 'ask for the MVR', createdAt: '2026-12-02T00:00:00Z', context: 'Draft: "hi bro"' },
  ]);
  assert.match(text, /newer lesson wins/);
  assert.ok(text.indexOf('#1 (2026-12-01): no bro') < text.indexOf('#2 (2026-12-02): ask for the MVR'));
  assert.match(text, /about the following draft of yours: """Draft: "hi bro""""/);
  assert.equal(learn.lessonsPromptText([]), '');
});

test('on the page, /learn is kept word for word and answered at once, even with the worker off', async () => {
  const out = await conversation.fromOwner({ channel: 'page', text: 'Не пиши «bro» /learn', telegram });
  assert.deepEqual(lessons.map((l) => [l.source, l.text, l.context]), [['page', 'Не пиши «bro»', null]]);
  assert.match(out.reply.text, /Learned \(#1\).*\/forget 1/);
  assert.equal(msgs.get(out.message.id).status, 'answered', 'a lesson is not a failed question');
  assert.equal(sent.length, 0, 'a page message is answered on the page');
});

test('in the bot, a lesson sent as a reply to a draft keeps the draft; /forget removes it', async () => {
  await conversation.fromOwner({ channel: 'bot', text: '/learn ask for the MVR before the CDL', context: 'Chat: Rec A\nDraft: send CDL', telegram });
  assert.equal(lessons[0].context, 'Chat: Rec A\nDraft: send CDL');
  assert.match(sent[0].text, /Learned \(#1\)/);
  await conversation.fromOwner({ channel: 'bot', text: '/learn', telegram });
  assert.match(sent[1].text, /#1 \(2026-12-08\): ask for the MVR before the CDL/);
  await conversation.fromOwner({ channel: 'bot', text: '/forget 1', telegram });
  assert.match(sent[2].text, /Removed lesson #1/);
  await conversation.fromOwner({ channel: 'bot', text: '/forget 1', telegram });
  assert.match(sent[3].text, /no lesson #1 in use/);
  assert.equal((await learning.lessonsForWorker()), '');
});

test('the bot hands /learn and /forget from the owner over, with the replied bot message; other commands pass', async () => {
  const { registerRecruiterAssistantHandlers } = require('../bot/handlers/recruiterAssistantHandlers');
  const handlers = [];
  const bot = { command: () => {}, action: () => {}, on: (event, fn) => handlers.push({ event, fn }) };
  const heard = [];
  registerRecruiterAssistantHandlers(bot, {
    conversation: { PROPOSAL_PATTERN: /^rasp:/, fromOwner: async (m) => heard.push([m.text, m.context]) },
    settings: { getSettings: async () => settings },
  });
  const onText = handlers.find((h) => h.event === 'text').fn;
  const passed = [];
  const ctx = (from, text, reply) => ({
    chat: { type: 'private' }, from: { id: from }, botInfo: { id: 42 }, telegram, sendChatAction: async () => {},
    message: { text, ...(reply ? { reply_to_message: reply } : {}) },
  });
  const draft = { from: { id: 42, is_bot: true }, text: 'Chat: Rec A\nDraft: hi bro' };
  await onText(ctx(777, '/learn no bro', draft), () => passed.push('learn'));
  await onText(ctx(777, 'no bro /learn', { from: { id: 99, is_bot: true }, text: 'another bot' }), () => passed.push('other bot'));
  await onText(ctx(777, '/forget 2'), () => passed.push('forget'));
  await onText(ctx(777, '/panel'), () => passed.push('panel'));
  await onText(ctx(555, '/learn hi'), () => passed.push('stranger'));
  assert.deepEqual(heard, [['/learn no bro', 'Chat: Rec A\nDraft: hi bro'], ['no bro /learn', null], ['/forget 2', null]]);
  assert.deepEqual(passed, ['panel', 'stranger']);
});

test('the worker\'s past-answer pairs are checked one by one; a bad batch is refused', () => {
  const good = { chatId: '501', ownerMessageId: '7', saidAt: '2026-12-01T10:00:00Z', recruiterText: 'solo driver?', ownerReply: 'send CDL' };
  const pairs = learning.cleanPairs({ pairs: [
    good,
    { ...good, chatId: 'abc' },
    { ...good, ownerMessageId: '0' },
    { ...good, saidAt: 'yesterday' },
    { ...good, ownerReply: '   ' },
    { ...good, ownerMessageId: '8', recruiterText: 'x'.repeat(5000) },
  ] });
  assert.equal(pairs.length, 2);
  assert.equal(pairs[1].recruiterText.length, 1000);
  assert.throws(() => learning.cleanPairs({ pairs: 'no' }), learning.ExamplesError);
  assert.throws(() => learning.cleanPairs({ pairs: new Array(201).fill(good) }), learning.ExamplesError);
});

test('the messages a sent draft put in Telegram are kept; anything malformed is dropped', async () => {
  assert.deepEqual(learning.cleanSent([{ chatId: '501', messageId: '9' }, { chatId: 'x', messageId: '1' }, null, { chatId: '-1001', messageId: '0' }]),
    [{ chatId: '501', messageId: '9' }]);
  assert.equal(await learning.recordSent('5', undefined, store), 0);
  assert.equal(await learning.recordSent('5', [{ chatId: '501', messageId: 9 }], store), 1);
  assert.deepEqual(store.recorded, { id: '5', sent: [{ chatId: '501', messageId: '9' }] });
});

test('a lesson that cannot be saved is said so, and never reaches the model as words', async () => {
  const add = store.addLesson;
  store.addLesson = async () => { throw new Error('db down'); };
  try {
    const out = await conversation.fromOwner({ channel: 'page', text: '/learn no bro', telegram });
    assert.match(out.reply.text, /could not save that/);
    assert.equal(msgs.get(out.message.id).status, 'failed');
  } finally {
    store.addLesson = add;
  }
});
