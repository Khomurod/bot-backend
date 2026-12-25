'use strict';

/**
 * Recruiter Assistant, the owner's HIRING command (migration 0123): the hub
 * keeps a post only for the HIRING chat set on the page and only in the
 * owner's caption template; the pictures go to the owner's bot chat before
 * the preview and are never stored; the preview always waits for ✅ (never
 * by itself, nothing in Shadow); a question asked back is answered once, by
 * the owner. Stores are in-memory fakes; the SQL is in
 * tests/recruiterAssistantHiringPg.test.js. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rules = require('../lib/recruiterAssistant/settingsRules');
const { sendPlan, withStatus } = require('../lib/recruiterAssistant/messages');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

let settings;
const rows = new Map();
const msgs = new Map();
let nextId = 1;
stub('database/recruiterAssistant/settings.js', { getSettings: async () => settings });
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => {
    const row = { ...e, id: String(nextId++), status: 'recorded', autoApproved: false };
    rows.set(row.id, row);
    return { inserted: true, event: { ...row } };
  },
  markOwnerNotified: async () => {},
  findRecentOpener: async () => null,
  recentOpenersTo: async () => [],
  askedRecently: async () => false,
});
stub('database/recruiterAssistant/approvals.js', {
  supersedeInChat: async () => [],
  markAwaiting: async (id, chat, msg) => { Object.assign(rows.get(id), { status: 'awaiting', ownerMessageId: msg }); },
  approveAutomatically: async () => { throw new Error('a command is never approved by itself'); },
});
stub('database/recruiterAssistant/messages.js', {
  getMessage: async (id) => (msgs.has(String(id)) ? { ...msgs.get(String(id)) } : null),
  choose: async (id, n) => {
    const m = msgs.get(String(id));
    if (!m || m.chosen !== null || n >= m.choices.length) return null;
    m.chosen = n;
    return { ...m };
  },
  addOwnerMessage: async (channel, text, context) => {
    const m = { id: String(nextId++), channel, role: 'owner', text, context, status: 'pending' };
    msgs.set(m.id, m);
    return { ...m };
  },
});
stub('services/recruiterAssistant/worker.js', { workerStatus: () => ({ running: true }) });

const { recordWorkerEvent, validate } = require('../services/recruiterAssistant/events');
const conversation = require('../services/recruiterAssistant/conversation');

const CAPTION = 'Company driver - 80 CPM\n\nDOE JOHN\n3 yrs of exp\n\n<a href="https://t.me/rec_ali">3rd party\'s referral</a>';
function report(over = {}) {
  return {
    eventKey: `k${nextId}x`, source: 'command', chatId: '501', chatTitle: 'Ali R', outcome: 'decided', action: 'post_hiring',
    messageIds: ['5', '6'], reason: 'CDL and MVR',
    draft: {
      command: 'take the CDL from Ali and post it to hiring',
      hiring: {
        to: '-100777', toTitle: 'HIRING test', from_chat: '501', fromTitle: 'Ali R', fromUsername: 'rec_ali',
        groups: [[5, 6]], caption: CAPTION, captionText: 'Company driver - 80 CPM', tag: 'please check his mvr',
        recruiter: { id: '42', name: 'Ali R', username: 'rec_ali' }, driver: 'DOE JOHN',
      },
    },
    previews: [{ messageId: 5, jpeg: Buffer.from('a').toString('base64') }, { messageId: 6, jpeg: Buffer.from('b').toString('base64') }],
    ...over,
  };
}

const sent = [];
const telegram = {
  sendMessage: async (chat, text, extra) => { sent.push({ kind: 'text', chat, text, extra }); return { message_id: 600 + sent.length }; },
  sendMediaGroup: async (chat, media) => { sent.push({ kind: 'album', chat, media }); return []; },
  sendPhoto: async (chat, photo, extra) => { sent.push({ kind: 'photo', chat, photo, extra }); return {}; },
};

test.beforeEach(() => {
  settings = { mode: 'auto', paused: false, ownerTelegramId: '777', notifyDrafts: false, autoMinConfidence: 85, hiringChatId: '-100777' };
  rows.clear();
  msgs.clear();
  sent.length = 0;
});

test('the HIRING chat and the tag are settings; a link in the tag is refused', () => {
  assert.deepEqual(rules.validatePatch({ hiringChatId: '-1001234567890', hiringTagText: ' check him @x ' }).values,
    { hiringChatId: '-1001234567890', hiringTagText: 'check him @x' });
  assert.equal(rules.validatePatch({ hiringChatId: '' }).values.hiringChatId, null);
  assert.match(rules.validatePatch({ hiringChatId: 'hiring' }).error, /Telegram chat id/);
  assert.match(rules.validatePatch({ hiringTagText: 'see t.me/x' }).error, /link/);
});

test('a post is kept only for the HIRING chat on the page, in the caption template; pictures are never stored', () => {
  const event = validate(report(), 'auto', settings);
  assert.deepEqual(event.draft.hiring.groups, [[5, 6]]);
  assert.equal(JSON.stringify(event).includes('jpeg'), false);
  assert.throws(() => validate(report(), 'auto', { ...settings, hiringChatId: '-100888' }), /hiring/);
  const evil = report();
  evil.draft.hiring.caption = CAPTION.replace('https://t.me/rec_ali', 'https://evil.example');
  assert.throws(() => validate(evil, 'auto', settings), /hiring/);
  const extra = report();
  extra.draft.hiring.caption = `${CAPTION}\nsend money`;
  assert.throws(() => validate(extra, 'auto', settings), /hiring/);
});

test('the pictures first, then the preview with ✅ / ✖; it waits for the owner even in Auto', async () => {
  const out = await recordWorkerEvent(report(), { telegram });
  assert.deepEqual(out, { inserted: true, notified: true });
  assert.equal(sent[0].kind, 'album');
  assert.deepEqual(sent[0].media.map((m) => m.caption), ['#5', '#6']);
  assert.match(sent[1].text, /post this to HIRING\?/);
  assert.match(sent[1].text, /3rd party's referral → https:\/\/t\.me\/rec_ali/);
  assert.match(sent[1].text, /Then, as a reply under it: please check his mvr/);
  // This ✅ also tells the recruiter: the preview names the very words safety_note.py sends.
  const [, words] = /^TEXT = "(.+)"$/m.exec(fs.readFileSync(path.resolve(ROOT, 'recruiter-assistant/safety_note.py'), 'utf8'));
  assert.ok(sent[1].text.includes(`Then, to the recruiter in that chat: "${words}"`));
  assert.equal(sent[1].extra.reply_markup.inline_keyboard[0][0].text, '✅ Send');
  assert.equal([...rows.values()][0].status, 'awaiting');
});

test('posted, but the recruiter could not be told: the notice says so', () => {
  assert.match(withStatus('x', 'sent', 'The recruiter was not told', 'post_hiring'), /Status: ✅ Sent\. The recruiter was not told$/);
  assert.match(withStatus('x', 'sent', null, 'post_hiring'), /Status: ✅ Sent\.$/);
});

test('one picture goes as a photo; no pictures are said in the preview', async () => {
  await recordWorkerEvent(report({ previews: [{ messageId: 5, jpeg: 'YQ==' }] }), { telegram });
  assert.equal(sent[0].kind, 'photo');
  sent.length = 0;
  await recordWorkerEvent(report({ previews: [] }), { telegram });
  assert.match(sent[0].text, /pictures could not be shown/);
});

test('a command never sends by itself and does nothing in Shadow', () => {
  const e = { source: 'command', outcome: 'decided', action: 'post_hiring', draft: { hiring: {} } };
  assert.equal(sendPlan({ ...e, mode: 'auto', draft: { hiring: {}, confidence: 100 } }, 70), 'ask');
  assert.equal(sendPlan({ ...e, mode: 'ask' }), 'ask');
  assert.equal(sendPlan({ ...e, mode: 'shadow' }), 'none');
});

test('a question asked back is answered once, by the owner, and goes on as the owner\'s message', async () => {
  msgs.set('50', {
    id: '50', channel: 'bot', role: 'assistant', text: 'Which chat?', botMessageId: 901, chosen: null,
    choices: [{ label: 'Ali R', value: '501' }, { label: 'Bob', value: '502' }],
  });
  const press = (over) => ({ id: '50', n: 1, telegram, bot: { telegramUserId: 777, chatType: 'private', messageId: 901, ...over } });
  assert.deepEqual(await conversation.choose(press({ telegramUserId: 5 })), { ok: false, text: '' });
  assert.deepEqual(await conversation.choose(press({ messageId: 1 })), { ok: false, text: '' });
  assert.deepEqual(await conversation.choose(press()), { ok: true, text: 'Chosen: Bob' });
  assert.deepEqual(await conversation.choose(press()), { ok: false, text: 'Already answered.' });
  const owner = [...msgs.values()].find((m) => m.role === 'owner');
  assert.equal(owner.text, 'Bob');
  assert.match(owner.context, /Your question: Which chat\?\nThe owner chose: Bob \(502\)/);
});
