'use strict';

/**
 * Recruiter Assistant, the owner's HIRING command, against a real PostgreSQL
 * (migration 0123, applied twice): a 'command' event is accepted; the owner's
 * message keeps what it answered; a question's buttons are chosen once; the
 * HIRING chat and tag are saved and checked. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

const MIGRATION = fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', '0123_recruiter_assistant_commands.sql'), 'utf8');

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  await h.query(MIGRATION);
  const layer = h.loadDataLayer(['recruiterAssistant/events', 'recruiterAssistant/messages', 'recruiterAssistant/settings', 'pool']);
  return {
    h,
    events: layer['recruiterAssistant/events'],
    messages: layer['recruiterAssistant/messages'],
    settings: layer['recruiterAssistant/settings'],
  };
}

test('a command event is accepted, and the old sources still are', { skip: skipWithoutPg() }, async (t) => {
  const { h, events } = await setup(t);
  const { inserted } = await events.recordEvent({
    eventKey: 'cmd-1', mode: 'auto', source: 'command', chatId: '501', messageIds: ['5', '6'], outcome: 'decided',
    action: 'post_hiring', draft: { hiring: { to: '-100777', groups: [[5, 6]] }, command: 'post it' },
  });
  assert.equal(inserted, true);
  await assert.rejects(h.query("UPDATE recruiter_assistant_events SET source = 'robot'"), /check constraint/);
});

test('the owner\'s message keeps what it answered; a question is chosen once', { skip: skipWithoutPg() }, async (t) => {
  const { h, messages } = await setup(t);
  const owner = await messages.addOwnerMessage('bot', 'post the CDL to hiring', 'Chat: Ali R\nDraft: hello');
  assert.equal(owner.context, 'Chat: Ali R\nDraft: hello');
  await messages.claimPending(3);
  const q = await messages.answer(owner.id, 'Which chat?', null, [{ label: 'Ali R', value: '501' }, { label: 'Bob', value: '502' }]);
  assert.deepEqual(q.choices.map((c) => c.label), ['Ali R', 'Bob']);
  assert.equal(await messages.choose(q.id, 5), null, 'no such option');
  assert.equal((await messages.choose(q.id, 1)).chosen, 1);
  assert.equal(await messages.choose(q.id, 0), null, 'only the first press counts');
  await assert.rejects(h.query("UPDATE recruiter_assistant_messages SET choices = '[1]'::jsonb WHERE id = $1", [q.id]), /check constraint/);
});

test('the HIRING chat and the tag are saved and checked', { skip: skipWithoutPg() }, async (t) => {
  const { h, settings } = await setup(t);
  const saved = await settings.updateSettings({ hiringChatId: '-1001234567890', hiringTagText: 'please check his mvr @x' }, 1);
  assert.equal(saved.hiringChatId, '-1001234567890');
  assert.equal(saved.hiringTagText, 'please check his mvr @x');
  await assert.rejects(h.query('UPDATE recruiter_assistant_settings SET hiring_chat_id = 0'), /check constraint/);
  await assert.rejects(h.query(`UPDATE recruiter_assistant_settings SET hiring_tag_text = '${'x'.repeat(301)}'`), /check constraint/);
});
