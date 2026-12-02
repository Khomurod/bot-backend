'use strict';

/**
 * Linking a recruiter to a Telegram account, for the leads bot's private chat.
 *
 * Two halves:
 *   - a person presses /start in the leads bot → remembered (`leads_bot_starts`)
 *     and told whether they are linked, and if not, how to get linked;
 *   - an administrator picks that person on the recruiter's card → linked, and
 *     the bot tells them so privately, which also proves the bot CAN write to
 *     them.
 *
 * ONLY SOMEONE WHO PRESSED /start CAN BE LINKED. A bot cannot open a private
 * chat on its own, so a typed id would look linked and receive nothing. And
 * one Telegram account is one recruiter (a unique index): two recruiters on
 * one account would mean one person answering from two numbers.
 */
const { displayName, linkedNotice, startReply } = require('../../lib/recruiting/privateChatText');
const { safeSend } = require('../telegramHtml');
const { getLeadsTelegram } = require('../leadsTelegramClient');

function defaultDeps() {
  /* eslint-disable global-require */
  return {
    db: require('../../database/db'),
    get telegram() {
      try { return getLeadsTelegram(); } catch (_) { return null; }
    },
  };
  /* eslint-enable global-require */
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function positiveId(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** /start in a private chat: remember the person, and say what they need to know. */
async function recordStart({
  telegramUserId, firstName = null, lastName = null, username = null,
}, deps = defaultDeps()) {
  const id = positiveId(telegramUserId);
  if (!id) throw httpError(400, 'telegramUserId is required');
  await deps.db.recordLeadsBotStart({
    telegramUserId: id, firstName, lastName, username,
  });
  const recruiter = await deps.db.getRecruiterByTelegramUserId(id);
  const linked = Boolean(recruiter && recruiter.active !== false);
  return {
    linked,
    reply: startReply({ telegramUserId: id, firstName, recruiter: linked ? recruiter : null }),
  };
}

/**
 * Link one recruiter to a person who pressed /start, or unlink (`null`).
 * Returns the recruiter row and whether the bot could tell them.
 */
async function linkRecruiterTelegram(recruiterId, telegramUserId, deps = defaultDeps()) {
  const rid = positiveId(recruiterId);
  if (!rid) throw httpError(400, 'Invalid id');
  if (telegramUserId == null || telegramUserId === '') {
    const row = await deps.db.setRecruiterTelegramUser(rid, null);
    if (!row) throw httpError(404, 'Recruiter not found');
    return { recruiter: row, notified: false };
  }

  const tid = positiveId(telegramUserId);
  if (!tid) throw httpError(400, 'That is not a Telegram user id.');
  const start = await deps.db.getLeadsBotStart(tid);
  if (!start) {
    throw httpError(400, 'That person has not pressed Start in the leads bot yet. Ask them to open the bot and press Start.');
  }
  const holder = await deps.db.getRecruiterByTelegramUserId(tid);
  if (holder && Number(holder.id) !== rid) {
    throw httpError(409, `That Telegram account is already linked to ${holder.name}. Unlink it there first.`);
  }

  let row;
  try {
    row = await deps.db.setRecruiterTelegramUser(rid, tid);
  } catch (err) {
    // Two administrators linking the same person at once: the index decides.
    if (err?.code === '23505') throw httpError(409, 'That Telegram account is already linked to another recruiter.');
    throw err;
  }
  if (!row) throw httpError(404, 'Recruiter not found');

  let notified = false;
  const { telegram } = deps;
  if (telegram) {
    try {
      await safeSend(() => telegram.sendMessage(String(tid), linkedNotice(row)), { maxAttempts: 2 });
      notified = true;
    } catch (err) {
      console.warn(`[LeadsBotDM] Linked recruiter ${rid}, but could not write to them: ${err.message}`);
    }
  }
  return { recruiter: row, notified };
}

/** The people who pressed /start, for the administrator's picker. Names only. */
async function listStarts(deps = defaultDeps()) {
  const rows = await deps.db.listLeadsBotStarts();
  return rows.map((row) => ({
    telegramUserId: String(row.telegram_user_id),
    name: displayName({ firstName: row.first_name, lastName: row.last_name }) || null,
    username: row.username || null,
    startedAt: row.started_at,
    lastSeenAt: row.last_seen_at,
    recruiterId: row.recruiter_id ?? null,
    recruiterName: row.recruiter_name || null,
  }));
}

module.exports = {
  defaultDeps,
  recordStart,
  linkRecruiterTelegram,
  listStarts,
};
