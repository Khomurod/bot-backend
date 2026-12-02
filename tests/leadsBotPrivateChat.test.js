/**
 * THE LEADS BOT IN A RECRUITER'S PRIVATE CHAT: copies and linking (owner,
 * 2 December 2026).
 *
 *   - only someone who pressed /start can be linked, one account per
 *     recruiter, and the bot tells them (which proves it can write to them);
 *   - a new lead texted from a linked recruiter's number arrives privately as
 *     the lead card plus a copy of the group's notice, both answering to the
 *     notice's mirror row;
 *   - a blocked bot or a Telegram outage never throws: the group has it all;
 *   - Wenze's after-hours answer is copied privately too.
 *
 * Dependencies are injected; made-up people and numbers.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL ||= 'postgresql://localhost/test';

const dm = require('../services/facebookLeads/recruiterDm');
const link = require('../services/facebookLeads/recruiterTelegramLink');
const text = require('../lib/recruiting/privateChatText');
const { postAiReplyToThread } = require('../services/recruiting/afterHoursThread');

const ANNA = {
  id: 7, name: 'Anna Testova', phone_number: '+15557770000', telegram_user_id: '5001', active: true,
};

function fakeTelegram({ fail = null } = {}) {
  const calls = { sent: [], copied: [] };
  let next = 700;
  return {
    calls,
    sendMessage: async (chatId, body, extra = {}) => {
      if (fail) throw fail;
      calls.sent.push({ chatId: String(chatId), body, extra });
      next += 1;
      return { message_id: next, chat: { id: chatId } };
    },
    copyMessage: async (chatId, fromChatId, messageId) => {
      if (fail) throw fail;
      calls.copied.push({ chatId: String(chatId), fromChatId: String(fromChatId), messageId });
      next += 1;
      return { message_id: next };
    },
  };
}

function dmDeps({ recruiters = { 7: ANNA }, telegram = fakeTelegram() } = {}) {
  const links = [];
  return {
    links,
    telegram,
    rc: { getRecruiterById: async (id) => recruiters[id] || null },
    db: { linkRecruiterDmMessage: async (row) => { links.push(row); } },
  };
}

test('a lead texted from a linked number: the card and a copy of the notice, both answering to the notice', async () => {
  const deps = dmDeps();
  const notice = {
    ok: true, mirrorId: 55, telegramChatId: '-100777', telegramMessageId: 300,
  };
  const out = await dm.sendLeadToRecruiter({ recruiterId: 7, leadText: 'New lead: Sample Driver', notice }, deps);
  assert.equal(out.ok, true);
  assert.deepEqual(deps.telegram.calls.sent.map((m) => [m.chatId, m.body]), [['5001', 'New lead: Sample Driver']]);
  assert.deepEqual(deps.telegram.calls.copied, [{ chatId: '5001', fromChatId: '-100777', messageId: 300 }]);
  assert.deepEqual(deps.links.map((l) => [l.telegramMessageId, l.mirrorId, l.recruiterId]), [[701, 55, 7], [702, 55, 7]]);
});

test('nothing goes privately to a recruiter with no Telegram, an inactive one, or a lead on the shared number', async () => {
  for (const recruiter of [{ ...ANNA, telegram_user_id: null }, { ...ANNA, active: false }]) {
    const deps = dmDeps({ recruiters: { 7: recruiter } });
    const out = await dm.sendToRecruiter({ recruiterId: 7, mirrorId: 1, text: 'x' }, deps);
    assert.equal(out.reason, 'not_linked');
    assert.deepEqual(deps.telegram.calls.sent, []);
  }
  const deps = dmDeps();
  const out = await dm.sendLeadToRecruiter({
    recruiterId: null, leadText: 'x', notice: { ok: true, mirrorId: 1 },
  }, deps);
  assert.equal(out.reason, 'nothing_to_send');
  assert.deepEqual(deps.telegram.calls.sent, []);
});

test('a blocked bot never throws, and links nothing', async () => {
  const blocked = Object.assign(new Error('403: Forbidden: bot was blocked by the user'), {
    response: { error_code: 403, description: 'Forbidden: bot was blocked by the user' },
  });
  const deps = dmDeps({ telegram: fakeTelegram({ fail: blocked }) });
  const warn = console.warn;
  const warned = [];
  console.warn = (line) => warned.push(line);
  try {
    const out = await dm.sendToRecruiter({ recruiterId: 7, mirrorId: 1, html: '<b>x</b>' }, deps);
    assert.equal(out.reason, 'send_failed');
  } finally { console.warn = warn; }
  assert.deepEqual(deps.links, []);
  assert.match(warned[0], /recruiter 7/);
  assert.doesNotMatch(warned[0], /\+1555/, 'never a number in the log');
});

test('a group chat is not a private reply; a private chat must still be linked to the copy\'s recruiter', async () => {
  const deps = {
    db: {
      getRecruiterByTelegramUserId: async (id) => (String(id) === '5001' ? ANNA : null),
      getMirrorByDmMessage: async () => ({ id: 41, dm_recruiter_id: 7 }),
    },
  };
  assert.equal(await dm.findPrivateReply('-100777', 1, deps), null);
  assert.equal((await dm.findPrivateReply('5001', 1, deps)).mirror.id, 41);
  await assert.rejects(dm.findPrivateReply('5009', 1, deps), (err) => err.statusCode === 403);
});

test('/start is remembered and answered: linked, or how to get linked', async () => {
  const started = [];
  let holder = null;
  const deps = {
    db: {
      recordLeadsBotStart: async (row) => { started.push(row); return row; },
      getRecruiterByTelegramUserId: async () => holder,
    },
  };
  const fresh = await link.recordStart({ telegramUserId: 5001, firstName: 'Anna' }, deps);
  assert.equal(fresh.linked, false);
  assert.match(fresh.reply, /Hi Anna!.*Settings → Recruiters & Numbers/s);
  assert.match(fresh.reply, /Your Telegram ID: 5001/);
  holder = ANNA;
  const linked = await link.recordStart({ telegramUserId: 5001, firstName: 'Anna' }, deps);
  assert.equal(linked.linked, true);
  assert.match(linked.reply, /linked to Anna Testova \(\+15557770000\)/);
  assert.equal(started.length, 2);
  await assert.rejects(link.recordStart({ telegramUserId: 'abc' }, deps), (err) => err.statusCode === 400);
});

function linkDeps({ started = true, holder = null, telegram = fakeTelegram() } = {}) {
  const writes = [];
  return {
    writes,
    telegram,
    db: {
      getLeadsBotStart: async () => (started ? { telegram_user_id: '5001' } : null),
      getRecruiterByTelegramUserId: async () => holder,
      setRecruiterTelegramUser: async (id, tid) => {
        writes.push([id, tid]);
        return { ...ANNA, id, telegram_user_id: tid };
      },
    },
  };
}

test('linking: only someone who pressed Start, never someone else\'s account, and the bot says hello', async () => {
  await assert.rejects(
    link.linkRecruiterTelegram(7, 5001, linkDeps({ started: false })),
    (err) => err.statusCode === 400 && /pressed Start/.test(err.message),
  );
  await assert.rejects(
    link.linkRecruiterTelegram(7, 5001, linkDeps({ holder: { id: 8, name: 'Boris Primerov' } })),
    (err) => err.statusCode === 409 && /Boris Primerov/.test(err.message),
  );

  const deps = linkDeps();
  const out = await link.linkRecruiterTelegram(7, '5001', deps);
  assert.deepEqual(deps.writes, [[7, 5001]]);
  assert.equal(out.notified, true);
  assert.equal(deps.telegram.calls.sent[0].chatId, '5001');
  assert.match(deps.telegram.calls.sent[0].body, /You are linked to Anna Testova/);

  const unlinked = linkDeps();
  const off = await link.linkRecruiterTelegram(7, null, unlinked);
  assert.deepEqual(unlinked.writes, [[7, null]]);
  assert.equal(off.notified, false);
});

test('linking still saves when the bot cannot write to them, and says so', async () => {
  const deps = linkDeps({ telegram: fakeTelegram({ fail: new Error('403: Forbidden') }) });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const out = await link.linkRecruiterTelegram(7, 5001, deps);
    assert.equal(out.notified, false);
    assert.deepEqual(deps.writes, [[7, 5001]]);
  } finally { console.warn = warn; }
});

test('the notes escape what a person typed', () => {
  const html = text.privateReplyHtml({
    recruiterName: 'Anna <b>', phone: '+15550001111', fromNumber: '+15557770000', text: 'a < b & c',
  });
  assert.match(html, /Anna &lt;b&gt;/);
  assert.match(html, /<pre>a &lt; b &amp; c<\/pre>/);
  assert.match(text.groupReplyHtml({ phone: '+1', text: 'x' }), /^💬 Answered in the group, SMS to \+1:/);
  assert.equal(text.displayName({ firstName: ' Anna ', lastName: null }), 'Anna');
});

test('Wenze\'s after-hours answer is copied to the private chat of the recruiter whose number answered', async () => {
  const copies = [];
  const deps = {
    telegram: fakeTelegram(),
    db: { insertFacebookLeadSmsMirror: async (row) => ({ ...row, id: 77 }) },
    sendToRecruiter: async (args) => { copies.push(args); return { ok: true }; },
  };
  const out = await postAiReplyToThread({
    telegramChatId: '-100777', phone: '+15550001111', text: 'We will call you tomorrow.', recruiter: ANNA,
  }, deps);
  assert.equal(out.ok, true);
  assert.deepEqual(copies, [{ recruiterId: 7, mirrorId: 77, copyFrom: { chatId: -100777, messageId: 701 } }]);
});
