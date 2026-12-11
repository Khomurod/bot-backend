'use strict';

/**
 * "Talk to the assistant" (11 December 2026): the owner's words on drafts waiting for ✅, and an
 * edit or a delete of a message the app sent. Stores are in-memory fakes here;
 * tests/recruiterAssistantOwnerActsPg.test.js runs the real SQL. Made-up ids and chats.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
function stub(rel, exports) {
  const filename = require.resolve(path.resolve(ROOT, rel));
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

let settings;
let ownerMessage;
let sentByApp;
const rows = new Map();
const told = [];
const recorded = [];
stub('database/recruiterAssistant/settings.js', { getSettings: async () => settings });
stub('database/recruiterAssistant/messages.js', { getMessage: async () => ownerMessage });
stub('database/recruiterAssistant/approvals.js', {
  getEvent: async (id) => (rows.has(String(id)) ? { ...rows.get(String(id)) } : null),
  decide: async (id, approve) => {
    const r = rows.get(String(id));
    if (!r || r.status !== 'awaiting') return null;
    r.status = approve ? 'approved' : 'rejected';
    return { ...r };
  },
  approveAutomatically: async () => null,
  markAwaiting: async (id) => ({ id }),
});
stub('database/recruiterAssistant/ownerActs.js', {
  waiting: async () => [],
  recentSent: async () => [],
  allSentByApp: async () => sentByApp,
  editAndApprove: async (id, messages) => {
    const r = rows.get(String(id));
    if (!r || r.status !== 'awaiting') return null;
    Object.assign(r, { status: 'approved', draft: { ...r.draft, messages, edited_by_owner: true } });
    return String(id);
  },
});
stub('database/recruiterAssistant/events.js', {
  recordEvent: async (e) => {
    recorded.push(e);
    return { inserted: true, event: { ...e, id: '700', status: 'recorded' } };
  },
  markOwnerNotified: async () => {},
});
stub('database/recruiterAssistant/trust.js', { streaks: async () => ({}) });
stub('services/recruiterAssistant/approvals.js', {
  tellOutcome: async (telegram, event) => told.push([event.id, event.status]),
  countTrust: async () => {},
  supersede: async () => 0,
});
stub('services/recruiterAssistant/repeats.js', { foldRepeatOpener: async (e) => e, isRepeatQuestion: async () => false });

const ownerActs = require('../services/recruiterAssistant/ownerActs');
const { recordWorkerEvent, WorkerEventError } = require('../services/recruiterAssistant/events');

function reset() {
  settings = { mode: 'ask', paused: false, approvalMinutes: 120, ownerTelegramId: '42', autoMinConfidence: 85 };
  ownerMessage = { id: '5', role: 'owner', status: 'working', channel: 'bot' };
  sentByApp = true;
  rows.clear();
  told.length = 0;
  recorded.length = 0;
  rows.set('9', { id: '9', status: 'awaiting', chatTitle: 'Rec A', draft: { messages: ['how many years?'] } });
  rows.set('10', { id: '10', status: 'awaiting', chatTitle: 'Rec B', draft: { messages: ['ok'] } });
  rows.set('11', { id: '11', status: 'sent', chatTitle: 'Rec C', draft: { messages: ['done'] } });
}

test("the owner's words send or skip exactly the drafts named, and say what happened", async () => {
  reset();
  const sent = await ownerActs.draftsFromWorker({ ownerMessageId: '5', op: 'send', ids: ['9', '11'] });
  assert.deepEqual(sent.results, [
    { id: '9', chat: 'Rec A', result: 'approved' },
    { id: '11', chat: 'Rec C', result: 'not waiting (sent)' },
  ]);
  assert.deepEqual(told, [['9', 'approved']], 'the notice says so');
  const skipped = await ownerActs.draftsFromWorker({ ownerMessageId: '5', op: 'skip', ids: ['10'] });
  assert.equal(skipped.results[0].result, 'skipped');
  assert.equal(rows.get('10').status, 'rejected');
});

test('only the owner\'s message being answered stands for ✅', async () => {
  for (const m of [null, { role: 'assistant', status: 'working', channel: 'bot' }, { role: 'owner', status: 'answered', channel: 'bot' },
    { role: 'owner', status: 'working', channel: 'group' }]) {
    reset();
    ownerMessage = m;
    await assert.rejects(ownerActs.draftsFromWorker({ ownerMessageId: '5', op: 'send', ids: ['9'] }), ownerActs.OwnerActError);
    assert.equal(rows.get('9').status, 'awaiting', 'nothing moved');
  }
  reset();
  ownerMessage = { ...ownerMessage, channel: 'page' };
  assert.equal((await ownerActs.draftsFromWorker({ ownerMessageId: '5', op: 'send', ids: ['9'] })).results[0].result, 'approved',
    'the page box (super admins only) counts too');
});

test('a rewritten draft is approved with the new words; one draft at a time', async () => {
  reset();
  const out = await ownerActs.draftsFromWorker({ ownerMessageId: '5', op: 'edit_send', ids: ['9'], messages: ['  how many   yrs of exp? '] });
  assert.equal(out.results[0].result, 'approved');
  assert.deepEqual(rows.get('9').draft.messages, ['how many yrs of exp?']);
  assert.equal(rows.get('9').draft.edited_by_owner, true);
  await assert.rejects(ownerActs.draftsFromWorker({ ownerMessageId: '5', op: 'edit_send', ids: ['9', '10'], messages: ['x'] }),
    /one draft and its words/);
});

test('nothing goes out unless the mode sends; skipping still works', async () => {
  reset();
  settings.mode = 'shadow';
  const out = await ownerActs.draftsFromWorker({ ownerMessageId: '5', op: 'send', ids: ['9'] });
  assert.match(out.results[0].result, /not sent/);
  assert.equal(rows.get('9').status, 'awaiting');
  assert.equal((await ownerActs.draftsFromWorker({ ownerMessageId: '5', op: 'skip', ids: ['9'] })).results[0].result, 'skipped');
});

let keys = 0;
function fixEvent(over = {}) {
  return {
    eventKey: `fix-${(keys += 1)}`, source: 'command', chatId: '501', chatTitle: 'Rec A', messageIds: [], outcome: 'decided',
    action: 'edit_sent', draft: { sent_ids: [77], old: ['gtg bro'], messages: ['gtg by safety'], command: 'edit the last one' },
    ...over,
  };
}

test('an edit or a delete is recorded only for a message the app sent, and waits for ✅ on its preview', async () => {
  reset();
  const shown = [];
  const telegram = { sendMessage: async (to, text, extra) => { shown.push({ text, extra }); return { message_id: 3 }; } };
  const out = await recordWorkerEvent(fixEvent(), { telegram });
  assert.deepEqual(out, { inserted: true, notified: true });
  assert.match(shown[0].text, /edit this message\?[\s\S]*#77 now: gtg bro[\s\S]*New: gtg by safety/);
  assert.equal(shown[0].extra.reply_markup.inline_keyboard[0][0].text, '✅ Send');
  const del = await recordWorkerEvent(fixEvent({ action: 'delete_sent', draft: { sent_ids: [77, 78], old: ['a', 'b'] } }), { telegram });
  assert.equal(del.notified, true);
  assert.match(shown[1].text, /delete for everyone\?[\s\S]*#78 now: b[\s\S]*deleted for everyone/);
  sentByApp = false;
  await assert.rejects(recordWorkerEvent(fixEvent(), { telegram }), (err) => err instanceof WorkerEventError && /not sent by the app/.test(err.message));
  sentByApp = true;
  await assert.rejects(recordWorkerEvent(fixEvent({ source: 'chat' }), { telegram }), WorkerEventError);
  await assert.rejects(recordWorkerEvent(fixEvent({ draft: { sent_ids: [77, 78], old: ['a', 'b'], messages: ['x'] } }), { telegram }),
    WorkerEventError, 'an edit is one message');
  assert.equal(recorded.length, 2, 'the refused ones were not recorded');
});
