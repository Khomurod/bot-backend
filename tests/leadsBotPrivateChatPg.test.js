'use strict';

/**
 * The leads bot in a recruiter's private chat, against PostgreSQL (migration
 * 0114): who pressed /start, one Telegram account per recruiter, and a private
 * copy that answers to its group message's mirror row. Requires
 * TEST_DATABASE_URL. Made-up people and numbers.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { createPgHarness, skipWithoutPg, allMigrationsSql } = require('./helpers/pgHarness');

const ALL_MIGRATIONS = allMigrationsSql();

async function setup(t) {
  const h = await createPgHarness(t, { extraDdl: ALL_MIGRATIONS });
  const { facebookLeads } = h.loadDataLayer(['facebookLeads']);
  const recruiter = async (name, phone) => (await h.query(
    `INSERT INTO recruiters (name, phone_number, phone_number_normalized) VALUES ($1, $2, $3) RETURNING id`,
    [name, phone, phone.replace(/\D/g, '').slice(-10)],
  )).rows[0].id;
  return { h, db: facebookLeads, recruiter };
}

test('/start is remembered once per person and refreshed; the list says whom each is linked to', {
  skip: skipWithoutPg(),
}, async (t) => {
  const { db, recruiter } = await setup(t);
  await db.recordLeadsBotStart({ telegramUserId: 5001, firstName: 'Anna', username: 'anna_t' });
  await db.recordLeadsBotStart({ telegramUserId: '5001', firstName: 'Anna', lastName: 'Testova' });
  await db.recordLeadsBotStart({ telegramUserId: 5002, firstName: 'Boris' });
  assert.equal(await db.recordLeadsBotStart({ telegramUserId: 'not-an-id' }), null);

  const annaId = await recruiter('Anna Testova', '+15557770000');
  await db.setRecruiterTelegramUser(annaId, 5001);

  const starts = await db.listLeadsBotStarts();
  assert.equal(starts.length, 2);
  const anna = starts.find((s) => String(s.telegram_user_id) === '5001');
  assert.equal(anna.last_name, 'Testova', 'a second /start refreshes the name');
  assert.equal(anna.username, null);
  assert.equal(anna.recruiter_id, annaId);
  assert.equal((await db.getRecruiterByTelegramUserId(5001)).id, annaId);
  assert.equal(await db.getRecruiterByTelegramUserId(5002), null);
});

test('one Telegram account is one recruiter; unlinking frees it', {
  skip: skipWithoutPg(),
}, async (t) => {
  const { db, recruiter } = await setup(t);
  const anna = await recruiter('Anna Testova', '+15557770000');
  const boris = await recruiter('Boris Primerov', '+15558880000');
  await db.setRecruiterTelegramUser(anna, 5001);
  await assert.rejects(db.setRecruiterTelegramUser(boris, 5001), (err) => err.code === '23505');
  await db.setRecruiterTelegramUser(anna, null);
  assert.equal(String((await db.setRecruiterTelegramUser(boris, 5001)).telegram_user_id), '5001');
  assert.equal(await db.setRecruiterTelegramUser(99999, 5003), null, 'no such recruiter');
});

test('a private copy answers to its mirror row, once, and goes with it', {
  skip: skipWithoutPg(),
}, async (t) => {
  const { h, db, recruiter } = await setup(t);
  const anna = await recruiter('Anna Testova', '+15557770000');
  const mirror = await db.insertFacebookLeadSmsMirror({
    telegramChatId: -100777,
    telegramMessageId: 300,
    driverPhone: '+15550001111',
    smsBody: 'Hi, this is Anna',
    sourceType: 'outbound_auto',
    recruiterId: anna,
    fromNumber: '+15557770000',
  });
  const copy = {
    telegramChatId: 5001, telegramMessageId: 70, mirrorId: mirror.id, recruiterId: anna,
  };
  await db.linkRecruiterDmMessage(copy);
  await db.linkRecruiterDmMessage(copy);

  const found = await db.getMirrorByDmMessage(5001, 70);
  assert.equal(found.id, mirror.id);
  assert.equal(found.driver_phone, '+15550001111');
  assert.equal(found.dm_recruiter_id, anna);
  assert.equal(await db.getMirrorByDmMessage(5001, 71), null);
  assert.equal(await db.getMirrorByDmMessage(-100777, 300), null, 'a group message is not a copy');
  // The group lookup does not see the copy either: every mirror row stays a group message.
  assert.equal(await db.getFacebookLeadSmsMirror(5001, 70), null);

  await h.query('DELETE FROM facebook_lead_sms_mirrors WHERE id = $1', [mirror.id]);
  assert.equal((await h.query('SELECT COUNT(*)::int AS n FROM recruiter_dm_messages')).rows[0].n, 0);
});

test('the migration is idempotent: a second run changes nothing', {
  skip: skipWithoutPg(),
}, async (t) => {
  const { h } = await setup(t);
  await h.query(ALL_MIGRATIONS);
  const cols = await h.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'recruiters' AND column_name = 'telegram_user_id'`,
  );
  assert.equal(cols.rows.length, 1);
});
