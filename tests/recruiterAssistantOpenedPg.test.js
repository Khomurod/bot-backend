'use strict';

/**
 * Recruiter Assistant, chats it opened itself, against a real PostgreSQL
 * (migration 0124): the openings already sent are taken over once, a new one
 * is kept and refreshed, and only the last 30 days are read. Made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

const MIGRATION = fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', '0124_recruiter_assistant_opened_chats.sql'), 'utf8');

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: allMigrationsSql() });
  const layer = h.loadDataLayer(['recruiterAssistant/openedChats', 'recruiterAssistant/events', 'pool']);
  return { h, opened: layer['recruiterAssistant/openedChats'], events: layer['recruiterAssistant/events'] };
}

test('openings already sent are taken over once; new ones are kept; 30 days are read', { skip: skipWithoutPg() }, async (t) => {
  const { h, opened, events } = await setup(t);
  const { event } = await events.recordEvent({
    eventKey: 'op-1', mode: 'ask', source: 'scan', chatId: '-1002688196976', messageIds: ['379690'], outcome: 'decided',
    action: 'reply', draft: { messages: ['Hello'], message_id: 379690, author_id: '9006407229' },
  });
  await h.query("UPDATE recruiter_assistant_events SET status = 'sent', sent_at = NOW() WHERE id = $1", [event.id]);
  await h.query(MIGRATION);
  await h.query(MIGRATION);
  assert.deepEqual(await opened.activeChatIds(), ['9006407229']);
  await opened.noteOpened('8146140618', 12);
  await opened.noteOpened('8146140618', null);
  assert.deepEqual((await opened.activeChatIds()).sort(), ['8146140618', '9006407229']);
  await h.query("UPDATE recruiter_assistant_opened_chats SET last_opened_at = NOW() - INTERVAL '31 days' WHERE chat_id = 9006407229");
  assert.deepEqual(await opened.activeChatIds(), ['8146140618']);
  await assert.rejects(h.query('INSERT INTO recruiter_assistant_opened_chats (chat_id) VALUES (-100123)'), /check constraint/);
});
