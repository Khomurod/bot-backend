'use strict';

/**
 * Photos the owner gives the assistant himself to post a driver to HIRING (11 December 2026): kept in
 * memory only, taken only from the owner, read back by the worker, dropped when done; the HIRING post
 * built from them is checked like any other. Made-up ids, people and bytes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { createFakePool, defaultRow } = require('./helpers/recruiterAssistantFakePool');

process.env.JWT_SECRET ||= 'test-secret';
process.env.DATABASE_URL ||= 'postgresql://localhost:5432/unused_in_this_test';
process.env.INTEGRATION_SECRET_KEY = 'a-made-up-integration-key-for-tests';

const ROOT = path.resolve(__dirname, '..');
const fake = createFakePool();
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
stub('database/pool.js', fake);
const fromOwner = [];
const conversationStub = {
  fromOwner: async (args) => { fromOwner.push(args); return { message: { id: '1' }, reply: null }; },
  PROPOSAL_PATTERN: /^rasp:(\d{1,18}):([yn])$/,
  CHOICE_PATTERN: /^rach:(\d{1,18}):([0-4])$/,
};
stub('services/recruiterAssistant/conversation.js', conversationStub);
stub('database/recruiterAssistant/messages.js', { recent: async () => [] });

const uploads = require('../services/recruiterAssistant/uploads');
const settingsStore = require('../database/recruiterAssistant/settings');
const { validate } = require('../services/recruiterAssistant/events');
const { noticeFor } = require('../lib/recruiterAssistant/messages');
const { registerRecruiterAssistantHandlers } = require('../bot/handlers/recruiterAssistantHandlers');
const { createRecruiterAssistantInternalRouter } = require('../server/routes/recruiterAssistantInternalRoutes');
const { createRecruiterAssistantSettingsRouter } = require('../server/routes/settings/recruiterAssistantRoutes');

const JPEG = (n) => ({ mime: 'image/jpeg', data: Buffer.from(`jpeg-${n}`) });
const HIRING = '-100555';

test('an upload lives in memory only, belongs to its message, and is gone when dropped', async () => {
  const id = uploads.create([JPEG(1), JPEG(2)]);
  assert.match(id, uploads.ID);
  assert.equal(uploads.link('41', id), id);
  assert.deepEqual(uploads.forMessage('41'), { id, count: 2 }, 'the worker is told the count, never the pictures');
  assert.equal(uploads.link('42', null), null, 'a later message is not the upload\'s unless it is asking');
  uploads.asking(id);
  assert.equal(uploads.link('43', null), id, 'the answer to "who is it from?" carries on with the same photos');
  uploads.settle(id);
  assert.equal(uploads.link('44', null), null, 'once the preview is shown, nothing more is linked');
  assert.deepEqual((await uploads.file(id, 1)).data, Buffer.from('jpeg-2'));
  assert.equal(uploads.dropFor({ draft: { hiring: { upload: { id } } } }), true);
  assert.equal(await uploads.file(id, 0), null);
  assert.equal(uploads.forMessage('41'), null);
});

test('only a few JPG or PNG photos, and an old upload is forgotten by itself', () => {
  assert.throws(() => uploads.create([]), /no photo/);
  assert.throws(() => uploads.create(Array.from({ length: 7 }, (_, n) => JPEG(n))), /at most 6/);
  assert.throws(() => uploads.create([{ mime: 'application/pdf', data: Buffer.from('x') }]), /only JPG or PNG/);
  assert.throws(() => uploads.create([{ mime: 'image/webp', data: Buffer.from('x') }]), /only JPG or PNG/);
  const t0 = Date.now();
  const id = uploads.create([JPEG(1)], t0);
  uploads.create([JPEG(2)], t0 + (uploads.TTL_MINUTES + 1) * 60000);
  assert.equal(uploads.forMessage(id), null);
  assert.equal(uploads.drop(id), false, 'already swept');
});

test('a photo sent to the bot is read from Telegram only when asked for, into memory', async () => {
  const asked = [];
  const telegram = { getFileLink: async (fileId) => { asked.push(fileId); return new URL('https://files.example/x'); } };
  const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode('photo-bytes').buffer });
  const id = uploads.create([{ fileId: 'AgACAgIAAxkBAAIB' }]);
  assert.equal(asked.length, 0);
  assert.equal((await uploads.file(id, 0, { telegram, fetchImpl })).data.toString(), 'photo-bytes');
  await uploads.file(id, 0, { telegram, fetchImpl });
  assert.equal(asked.length, 1, 'read once, then kept in memory until dropped');
  uploads.drop(id);
});

function fakeBot() {
  const handlers = {};
  return {
    handlers,
    command: () => {},
    action: () => {},
    on: (what, fn) => { handlers[[].concat(what).join('|')] = fn; },
  };
}

test('the bot takes photos only from the owner in the private chat, an album as one upload', async () => {
  fromOwner.length = 0;
  const bot = fakeBot();
  const settings = { getSettings: async () => ({ ownerTelegramId: '777', ownerVerifiedAt: new Date() }) };
  registerRecruiterAssistantHandlers(bot, { settings, albumMs: 5 });
  const photo = bot.handlers['photo|document'];
  const ctx = (over) => ({
    chat: { type: 'private', id: 777 }, from: { id: 777 }, telegram: { sendMessage: async () => {} },
    message: { message_id: 1, media_group_id: 'g1', photo: [{ file_id: 'small_file_id_00' }, { file_id: 'big_file_id_0001' }] },
    ...over,
  });
  let passed = 0;
  const next = async () => { passed += 1; };
  await photo(ctx({}), next);
  await photo(ctx({ message: { message_id: 2, media_group_id: 'g1', caption: 'send to hiring, from April',
    photo: [{ file_id: 'big_file_id_0002' }] } }), next);
  await photo(ctx({ from: { id: 8 } }), next);
  await photo(ctx({ chat: { type: 'group', id: -1 } }), next);
  await photo(ctx({ message: { message_id: 3, document: { file_id: 'pdf_file_id_0001', mime_type: 'application/pdf' } } }), next);
  assert.equal(passed, 3, 'a stranger, a group and a PDF fall through untouched');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fromOwner.length, 1, 'the album is one message');
  assert.equal(fromOwner[0].channel, 'bot');
  assert.equal(fromOwner[0].text, 'send to hiring, from April');
  assert.equal(uploads.forMessage('x'), null);
  uploads.link('m1', fromOwner[0].upload);
  assert.deepEqual(uploads.forMessage('m1'), { id: fromOwner[0].upload, count: 2 });
  uploads.drop(fromOwner[0].upload);
});

function hiringBody(upload) {
  return {
    eventKey: 'photo-1', source: 'command', chatId: '601', chatTitle: 'April', messageIds: [], outcome: 'decided',
    action: 'post_hiring',
    draft: { hiring: {
      to: HIRING, toTitle: 'HIRING', from_chat: '601', fromTitle: 'April', groups: [], upload,
      caption: 'Company driver - 80 CPM\n\nDOE JOHN\n7 yrs of exp\n\n<a href="https://t.me/april_hr">3rd party\'s referral</a>',
      tag: 'please check his mvr and psp @safety_x', recruiter: { id: '601', name: 'April', username: 'april_hr' },
    } },
  };
}

test('a HIRING post from photos is checked like any other, and its preview says which photo is which', () => {
  const settings = { hiringChatId: HIRING };
  const ok = { id: 'b'.repeat(32), order: [1, 0, 3], kinds: ['CDL front', 'CDL back', 'med card'] };
  const event = validate(hiringBody(ok), 'ask', settings);
  assert.deepEqual(event.draft.hiring.upload, ok);
  assert.equal(event.draft.hiring.from_chat, '601', 'the recruiter\'s chat: where Safety\'s answer goes back');
  const notice = noticeFor({ ...event, outcome: 'decided' });
  assert.match(notice, /3 photo\(s\) you sent, in this order: 2 \(CDL front\), 1 \(CDL back\), 4 \(med card\)/);
  assert.match(notice, /3rd party's referral/);
  for (const bad of [{ ...ok, id: 'nope' }, { ...ok, kinds: ['CDL front', 'selfie', 'med card'] }, { ...ok, order: [1, 1, 3] },
    { ...ok, order: [] }]) {
    assert.throws(() => validate(hiringBody(bad), 'ask', settings), /hiring/);
  }
});

test('a limit is a warning on the preview and the owner\'s words go under the card (11 December 2026)', () => {
  const body = hiringBody(undefined);
  delete body.draft.hiring.upload;
  body.messageIds = ['5'];
  Object.assign(body.draft.hiring, {
    groups: [[5]],
    caption: 'Company driver - 90 CPM\n\nBOE BILL\n? yrs of exp\n\n<a href="https://t.me/april_hr">3rd party\'s referral</a>',
    tag: 'please check his mvr and psp @safety_x, he is ready asap, in IL now',
    warnings: ['90 CPM is above your ceiling of 85', 'the years of experience are not known: the post says ? yrs'],
  });
  const event = validate(body, 'ask', { hiringChatId: HIRING });
  const notice = noticeFor({ ...event, outcome: 'decided' });
  assert.match(notice, /Company driver - 90 CPM\n\nBOE BILL\n\? yrs of exp/);
  assert.match(notice, /reply under it: please check his mvr and psp @safety_x, he is ready asap, in IL now/);
  assert.match(notice, /⚠️ Check before ✅: 90 CPM is above your ceiling of 85; the years of experience are not known/);
});

const TOKEN = 'f'.repeat(64);
const worker = {
  isWorkerToken: (t) => t === TOKEN, noteWorkerHeartbeat: () => {}, workerStatus: () => ({ running: true }),
  reconcileRecruiterAssistant: async () => {}, probeTelegram: async () => 'started', refreshRequested: () => false,
  noteTelegramInfo: () => {},
};

test('photos picked on the page reach the assistant; the worker reads them back; drop forgets them', async () => {
  fake.db.row = defaultRow();
  settingsStore.invalidateCache();
  fromOwner.length = 0;
  const app = express();
  app.use(express.json());
  app.use('/internal', createRecruiterAssistantInternalRouter({ telegram: null, worker }));
  app.use('/s', createRecruiterAssistantSettingsRouter({
    authMiddleware: (req, res, next) => { req.admin = { id: 5, role_keys: ['super_admin'] }; next(); }, telegram: null, worker,
  }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const form = new FormData();
    form.append('text', 'send to hiring, from April');
    form.append('photos', new Blob([Buffer.from('front')], { type: 'image/jpeg' }), 'front.jpg');
    form.append('photos', new Blob([Buffer.from('back')], { type: 'image/png' }), 'back.png');
    const sent = await fetch(`${base}/s/recruiter-assistant/chat/photos`, { method: 'POST', body: form });
    assert.equal(sent.status, 200);
    assert.equal(fromOwner[0].channel, 'page');
    assert.equal(fromOwner[0].text, 'send to hiring, from April');
    const id = fromOwner[0].upload;
    const read = await fetch(`${base}/internal/uploads/${id}/1`, { headers: { 'X-RA-Token': TOKEN } });
    assert.deepEqual(await read.json(), { mime: 'image/png', data: Buffer.from('back').toString('base64') });
    const pdf = new FormData();
    pdf.append('photos', new Blob([Buffer.from('%PDF')], { type: 'application/pdf' }), 'mvr.pdf');
    assert.equal((await fetch(`${base}/s/recruiter-assistant/chat/photos`, { method: 'POST', body: pdf })).status, 400);
    await fetch(`${base}/internal/uploads/${id}/drop`, { method: 'POST', headers: { 'X-RA-Token': TOKEN } });
    assert.equal((await fetch(`${base}/internal/uploads/${id}/0`, { headers: { 'X-RA-Token': TOKEN } })).status, 404);
  } finally {
    server.close();
  }
});
