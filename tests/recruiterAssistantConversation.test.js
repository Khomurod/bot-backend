'use strict';

/**
 * Recruiter Assistant, the owner's conversation (migration 0118): what a
 * proposal may change (a closed list, checked like a save from the page), that
 * it is applied only on the owner's ✅ — once —, that a stranger's press does
 * nothing, and that the owner's plain words in the bot reach the assistant
 * while everybody else's fall through. Stores are in-memory fakes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const proposals = require('../lib/recruiterAssistant/proposals');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

let settings;
const saved = [];
const msgs = new Map();
let nextId = 1;
stub('database/recruiterAssistant/settings.js', {
  getSettings: async () => settings,
  updateSettings: async (patch) => { saved.push(patch); settings = { ...settings, ...patch }; return settings; },
  RecruiterAssistantSettingsError: class extends Error {},
});
stub('database/recruiterAssistant/events.js', { spentToday: async () => 0, listRecent: async () => [] });
stub('database/recruiterAssistant/messages.js', {
  addOwnerMessage: async (channel, text) => { const m = { id: String(nextId++), channel, role: 'owner', text, status: 'pending' }; msgs.set(m.id, m); return { ...m }; },
  answerDirectly: async (id, text, status = 'failed') => { msgs.get(id).status = status; const m = { id: String(nextId++), channel: msgs.get(id).channel, role: 'assistant', text }; msgs.set(m.id, m); return { ...m }; },
  answer: async (id, text, proposal) => {
    const owner = msgs.get(String(id));
    if (!owner || owner.status !== 'working') return null;
    owner.status = 'answered';
    const m = { id: String(nextId++), channel: owner.channel, role: 'assistant', text, proposal, proposalStatus: proposal ? 'proposed' : null };
    msgs.set(m.id, m);
    return { ...m };
  },
  claimPending: async () => [...msgs.values()].filter((m) => m.status === 'pending').map((m) => { m.status = 'working'; return { ...m }; }),
  recent: async () => [...msgs.values()],
  setBotMessageId: async (id, botId) => { msgs.get(String(id)).botMessageId = botId; },
  getMessage: async (id) => (msgs.has(String(id)) ? { ...msgs.get(String(id)) } : null),
  decideProposal: async (id, approve) => {
    const m = msgs.get(String(id));
    if (!m || m.proposalStatus !== 'proposed') return null;
    m.proposalStatus = approve ? 'applied' : 'rejected';
    return { ...m };
  },
  markProposalFailed: async (id) => { msgs.get(String(id)).proposalStatus = 'rejected'; },
  stuck: async () => [],
});
const lessons = [];
stub('database/recruiterAssistant/ownerActs.js', { waiting: async () => [], recentSent: async () => [] });
stub('database/recruiterAssistant/learning.js', {
  addLesson: async (source, text, context) => { const l = { id: String(lessons.length + 1), source, text, context, active: true, createdAt: new Date() }; lessons.push(l); return l; },
  activeLessons: async () => lessons.filter((l) => l.active),
  removeLesson: async (id) => { const l = lessons.find((x) => x.id === String(id) && x.active); if (l) l.active = false; return Boolean(l); },
  examplesSummary: async () => ({ count: 7, lastAdded: null, newest: null }),
});
const reconciles = [];
const worker = { workerStatus: () => ({ running: true }), reconcileRecruiterAssistant: async (r) => reconciles.push(r) };
stub('services/recruiterAssistant/worker.js', worker);

const conversation = require('../services/recruiterAssistant/conversation');

const sent = [];
const telegram = { sendMessage: async (chat, text, extra) => { sent.push({ chat, text, extra }); return { message_id: 900 + sent.length }; } };

test.beforeEach(() => {
  settings = { ownerTelegramId: '777', ownerVerifiedAt: new Date(), rulesText: 'Old rule.', mode: 'shadow' };
  saved.length = 0;
  msgs.clear();
  sent.length = 0;
  reconciles.length = 0;
});

test('a proposal may change only the listed settings, checked like the page, never credentials or the owner', () => {
  const ok = proposals.normaliseProposal({ kind: 'change', summary: 'limit', settings: [{ key: 'dailyBudgetUsd', value: '25' }] });
  assert.deepEqual(ok.proposal.settings, { dailyBudgetUsd: 25 });
  assert.match(proposals.normaliseProposal({ kind: 'change', settings: [{ key: 'ownerTelegramId', value: '"1"' }] }).error, /cannot be changed/);
  assert.match(proposals.normaliseProposal({ kind: 'change', settings: [{ key: 'telegramSession', value: '"x"' }] }).error, /cannot be changed/);
  // Auto is a proposal like any other: applied only on the owner's ✅.
  assert.deepEqual(proposals.normaliseProposal({ kind: 'change', settings: [{ key: 'mode', value: '"auto"' }] }).proposal.settings, { mode: 'auto' });
  assert.match(proposals.normaliseProposal({ kind: 'change', settings: [{ key: 'dailyBudgetUsd', value: '500' }] }).error, /between 1 and 100/);
  assert.equal(proposals.normaliseProposal({ kind: 'none' }).proposal, null);
  assert.match(proposals.normaliseProposal({ kind: 'change', rules_replace_old: 'Missing text' }, 'Old rule.').error, /not in the rules/);
});

test('a standing order is added under its own heading, dated', () => {
  const { proposal } = proposals.normaliseProposal({ kind: 'change', summary: 's', rules_append: 'Forward approved drivers to Dispatch.' }, 'Old rule.');
  const { text } = proposals.rulesAfter('Old rule.', proposal, new Date('2026-12-08T12:00:00Z'));
  assert.equal(text, `Old rule.\n\n${proposals.STANDING_HEADING}\n- (2026-12-08) Forward approved drivers to Dispatch.`);
});

test('the owner writes in the bot; the answer with a proposal comes back there with ✅ / ✖', async () => {
  await conversation.fromOwner({ channel: 'bot', text: 'raise the limit to 25', telegram, worker });
  const inbox = await conversation.claimForWorker({ wait: 0 });
  assert.equal(inbox.messages.length, 1);
  assert.ok(!JSON.stringify(inbox.context).includes('credential'));
  await conversation.answerFromWorker(inbox.messages[0].id, {
    text: 'I will raise it. Press ✅.', change: { kind: 'change', summary: 'Raise the limit', settings: [{ key: 'dailyBudgetUsd', value: '25' }] },
  }, { telegram });
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /dailyBudgetUsd: 25/);
  assert.equal(sent[0].extra.reply_markup.inline_keyboard[0][0].callback_data.startsWith('rasp:'), true);
  assert.deepEqual(saved, [], 'nothing is changed before ✅');
});

test('✅ applies once; a stranger or another message cannot; ✖ cancels', async () => {
  await conversation.fromOwner({ channel: 'bot', text: 'limit 25', telegram, worker });
  const { messages } = await conversation.claimForWorker({ wait: 0 });
  await conversation.answerFromWorker(messages[0].id, { text: 'ok', change: { kind: 'change', summary: 's', settings: [{ key: 'dailyBudgetUsd', value: '25' }] } }, { telegram });
  const answer = [...msgs.values()].find((m) => m.role === 'assistant');
  const bot = (over) => ({ telegramUserId: 777, chatType: 'private', messageId: answer.botMessageId, ...over });
  assert.deepEqual(await conversation.decide({ id: answer.id, approve: true, bot: bot({ telegramUserId: 9 }), worker }), { ok: false, text: '' });
  assert.deepEqual(await conversation.decide({ id: answer.id, approve: true, bot: bot({ messageId: 1 }), worker }), { ok: false, text: '' });
  const out = await conversation.decide({ id: answer.id, approve: true, bot: bot(), worker });
  assert.equal(out.text, 'Applied.');
  assert.deepEqual(saved, [{ dailyBudgetUsd: 25 }]);
  assert.deepEqual(reconciles, ['settings']);
  const again = await conversation.decide({ id: answer.id, approve: true, bot: bot(), worker });
  assert.match(again.text, /Already answered/);
  assert.equal(saved.length, 1);
});

test('with the worker not running the owner is told at once, in words', async () => {
  const off = { ...worker, workerStatus: () => ({ running: false }) };
  const out = await conversation.fromOwner({ channel: 'bot', text: 'status?', telegram, worker: off });
  assert.match(out.reply.text, /not running/);
  assert.match(sent[0].text, /not running/);
});

test('a proposal that fails the checks is dropped and the reason is said', async () => {
  await conversation.fromOwner({ channel: 'page', text: 'set limit 500', telegram, worker });
  const { messages } = await conversation.claimForWorker({ wait: 0 });
  const out = await conversation.answerFromWorker(messages[0].id, { text: 'ok', change: { kind: 'change', settings: [{ key: 'dailyBudgetUsd', value: '500' }] } }, { telegram });
  assert.equal(out.proposal, false);
  const answer = [...msgs.values()].find((m) => m.role === 'assistant');
  assert.match(answer.text, /could not prepare that change: the setting dailyBudgetUsd: The daily limit must be between 1 and 100/);
  assert.equal(sent.length, 0, 'a page question is answered on the page');
});

test('in the bot, only the verified owner\'s plain words reach the assistant', async () => {
  const { registerRecruiterAssistantHandlers } = require('../bot/handlers/recruiterAssistantHandlers');
  const handlers = [];
  const bot = { command: () => {}, action: () => {}, on: (event, fn) => handlers.push({ event, fn }) };
  const heard = [];
  registerRecruiterAssistantHandlers(bot, {
    conversation: { PROPOSAL_PATTERN: /^rasp:/, fromOwner: async (m) => heard.push(m.text) },
    settings: { getSettings: async () => settings },
  });
  const onText = handlers.find((h) => h.event === 'text').fn;
  const passed = [];
  const ctx = (from, text, type = 'private') => ({
    chat: { type }, from: { id: from }, message: { text }, telegram, sendChatAction: async () => {},
  });
  await onText(ctx(777, 'what is new?'), () => passed.push('owner'));
  await onText(ctx(777, '/recruiter'), () => passed.push('command'));
  await onText(ctx(9, 'hello'), () => passed.push('stranger'));
  await onText(ctx(777, 'hi team', 'group'), () => passed.push('group'));
  assert.deepEqual(heard, ['what is new?']);
  assert.deepEqual(passed, ['command', 'stranger', 'group']);
});
