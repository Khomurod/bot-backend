/**
 * THE LEADS BOT IN A RECRUITER'S PRIVATE CHAT: the relay (owner, 2 December 2026).
 *
 * The group keeps everything. A recruiter whose Telegram is linked also gets
 * the texts on THEIR number privately, and can answer there:
 *
 *   - a reply to a private copy leaves from the conversation's number, is
 *     shown in the group as a reply to the conversation, recorded once (keyed
 *     on that group post), and confirmed in the private chat;
 *   - a reply typed in the group is copied to the owner's private chat;
 *   - a person whose chat is no longer linked cannot text from a number;
 *   - a candidate's text to the number is copied privately BEFORE any
 *     after-hours answer.
 *
 * Collaborators are replaced at the module seam; nothing reaches RingCentral,
 * Telegram or a database. Made-up people and numbers.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL ||= 'postgresql://localhost/test';
process.env.MANAGEMENT_GROUP_ID ||= '-1';
process.env.JWT_SECRET ||= 'test-secret';
process.env.PORT ||= '3001';

const DB_PATH = require.resolve('../database/db');
const RC_PATH = require.resolve('../database/ringcentral');
const SMS_PATH = require.resolve('../services/ringCentralSmsService');
const LEADS_TG_PATH = require.resolve('../services/leadsTelegramClient');
const CONVOS_PATH = require.resolve('../database/recruitingConversations');
const AFTER_HOURS_PATH = require.resolve('../services/recruiting/afterHoursThread');
const MIRROR_PATH = require.resolve('../services/facebookLeadSmsMirrorService');
const RELOADED = [
  MIRROR_PATH,
  require.resolve('../services/facebookLeads/smsMirrorLookup'),
  require.resolve('../services/facebookLeads/smsReplyRelay'),
  require.resolve('../services/facebookLeads/recruiterDm'),
];

const GROUP = '-100777';
const ANNA = {
  id: 7, name: 'Anna Testova', phone_number: '+15557770000', telegram_user_id: '5001', active: true,
};
const BORIS = {
  id: 8, name: 'Boris Primerov', phone_number: '+15558880000', telegram_user_id: null, active: true,
};
const CONVERSATION = {
  id: 41,
  telegram_chat_id: GROUP,
  telegram_message_id: '300',
  driver_phone: '+15550001111',
  lead_name: 'Sample Driver',
  recruiter_id: 7,
  from_number: '+15557770000',
};

function fakeTelegram(calls) {
  let next = 600;
  return {
    sendMessage: async (chatId, text, extra = {}) => {
      calls.sent.push({ chatId: String(chatId), text, extra });
      next += 1;
      return { message_id: next, chat: { id: chatId } };
    },
    copyMessage: async (chatId, fromChatId, messageId) => {
      calls.order.push('copy');
      calls.copied.push({ chatId: String(chatId), fromChatId: String(fromChatId), messageId: Number(messageId) });
      next += 1;
      return { message_id: next };
    },
  };
}

function load({ recruiters = { 7: ANNA, 8: BORIS }, dmLinks = {} } = {}) {
  const calls = {
    asRecruiter: [], inserted: [], links: [], sent: [], copied: [], order: [],
  };
  const telegram = fakeTelegram(calls);
  require.cache[DB_PATH] = {
    exports: {
      getFacebookLeadSmsMirror: async (chatId, messageId) => (
        String(chatId) === GROUP && String(messageId) === CONVERSATION.telegram_message_id ? CONVERSATION : null
      ),
      insertFacebookLeadSmsMirror: async (row) => {
        calls.inserted.push(row);
        return { ...row, id: 900 + calls.inserted.length };
      },
      getRecruiterByTelegramUserId: async (id) => Object.values(recruiters)
        .find((r) => String(r.telegram_user_id) === String(id)) || null,
      getMirrorByDmMessage: async (chatId, messageId) => dmLinks[`${chatId}:${messageId}`] || null,
      linkRecruiterDmMessage: async (row) => { calls.links.push(row); },
    },
  };
  require.cache[RC_PATH] = {
    exports: {
      getRecruiterById: async (id) => recruiters[id] || null,
      getRecruiterByNormalizedNumber: async (norm) => Object.values(recruiters)
        .find((r) => String(r.phone_number).replace(/\D/g, '').slice(-10) === norm) || null,
      normalizePhone: (v) => String(v || '').replace(/\D/g, '').slice(-10),
      recruiterCanSendSms: () => true,
    },
  };
  require.cache[SMS_PATH] = {
    exports: {
      sendSms: async () => ({ ok: true, fromNumber: '+14704804679', messageId: 'rc-shared' }),
      sendSmsAsRecruiter: async (recruiter, to, text) => {
        calls.asRecruiter.push({ as: recruiter.id, to, text });
        return { ok: true, fromNumber: recruiter.phone_number, messageId: 'rc-own' };
      },
    },
  };
  require.cache[LEADS_TG_PATH] = {
    exports: { getLeadsTelegram: () => telegram, sendToChatIdWithFallback: (send, id) => send(id) },
  };
  require.cache[CONVOS_PATH] = {
    exports: { getConversation: async () => null, closeConversation: async () => null },
  };
  require.cache[AFTER_HOURS_PATH] = {
    exports: { considerAfterHoursReply: async () => { calls.order.push('afterHours'); return null; } },
  };
  for (const path of RELOADED) delete require.cache[path];
  const mirrorService = require(MIRROR_PATH);
  const restore = () => {
    for (const path of [DB_PATH, RC_PATH, SMS_PATH, LEADS_TG_PATH, CONVOS_PATH, AFTER_HOURS_PATH, ...RELOADED]) {
      delete require.cache[path];
    }
  };
  return {
    mirrorService, calls, telegram, restore,
  };
}

const COPY_OF_CONVERSATION = { ...CONVERSATION, dm_recruiter_id: 7 };

test('a reply in the private chat texts from the conversation\'s number, shows in the group, and is confirmed privately', async () => {
  const { mirrorService, calls, telegram, restore } = load({ dmLinks: { '5001:70': COPY_OF_CONVERSATION } });
  try {
    const result = await mirrorService.handleTelegramSmsReply(telegram, {
      telegramChatId: '5001', replyToMessageId: 70, replyText: 'Can you talk at 3?', userReplyMessageId: 71,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(calls.asRecruiter, [{ as: 7, to: '+15550001111', text: 'Can you talk at 3?' }]);

    const [groupPost, confirmation] = calls.sent;
    assert.equal(groupPost.chatId, GROUP, 'shown in the group');
    assert.equal(groupPost.extra.reply_to_message_id, 300, 'as a reply to the conversation');
    assert.match(groupPost.text, /<b>Anna Testova<\/b> answered privately, SMS to \+15550001111 from \+15557770000/);
    assert.match(groupPost.text, /<pre>Can you talk at 3\?<\/pre>/);
    assert.equal(confirmation.chatId, '5001', 'confirmed where it was typed');
    assert.equal(confirmation.extra.reply_to_message_id, 71);

    assert.equal(calls.inserted.length, 1, 'recorded once');
    assert.equal(calls.inserted[0].sourceType, 'outbound_recruiter');
    assert.equal(calls.inserted[0].telegramChatId, GROUP, 'every mirror row stays a group message');
    assert.equal(calls.inserted[0].telegramMessageId, 601, 'keyed on the group post');
    assert.deepEqual(calls.links, [{
      telegramChatId: '5001', telegramMessageId: 71, mirrorId: 41, recruiterId: 7,
    }], 'the recruiter\'s own message answers to the same conversation');
  } finally { restore(); }
});

test('a reply typed in the group is copied to the owner\'s private chat', async () => {
  const { mirrorService, calls, telegram, restore } = load();
  try {
    await mirrorService.handleTelegramSmsReply(telegram, {
      telegramChatId: GROUP, replyToMessageId: 300, replyText: 'Call me back', userReplyMessageId: 310, fromName: 'Boris Primerov',
    });
    assert.equal(calls.inserted[0].telegramMessageId, 310, 'the group key is unchanged');
    const privateCopy = calls.sent.find((m) => m.chatId === '5001');
    assert.ok(privateCopy, 'Anna sees it privately');
    assert.match(privateCopy.text, /<b>Boris Primerov<\/b> answered in the group, SMS to \+15550001111/);
    assert.equal(calls.links[0].mirrorId, 41, 'a reply to that copy is a reply to the conversation');
    const confirmation = calls.sent.find((m) => m.chatId === GROUP);
    assert.equal(confirmation.extra.reply_to_message_id, 310, 'the group confirmation is as before');
  } finally { restore(); }
});

test('a conversation whose recruiter has no Telegram stays in the group only', async () => {
  const { mirrorService, calls, telegram, restore } = load({ recruiters: { 7: { ...ANNA, telegram_user_id: null } } });
  try {
    await mirrorService.handleTelegramSmsReply(telegram, {
      telegramChatId: GROUP, replyToMessageId: 300, replyText: 'ok', userReplyMessageId: 311,
    });
    assert.deepEqual(calls.sent.map((m) => m.chatId), [GROUP]);
    assert.deepEqual(calls.links, []);
  } finally { restore(); }
});

test('an unlinked private chat cannot text from anyone\'s number', async () => {
  const { mirrorService, calls, telegram, restore } = load({ dmLinks: { '5001:70': COPY_OF_CONVERSATION } });
  try {
    await assert.rejects(
      mirrorService.handleTelegramSmsReply(telegram, {
        telegramChatId: '5002', replyToMessageId: 70, replyText: 'hello', userReplyMessageId: 72,
      }),
      (err) => err.statusCode === 403 && /not linked/.test(err.message),
    );
    assert.deepEqual(calls.asRecruiter, [], 'nothing was sent');
  } finally { restore(); }
});

test('a copy sent to a different recruiter is refused; a message that is no copy is a 404', async () => {
  const { mirrorService, calls, telegram, restore } = load({
    dmLinks: { '5001:70': { ...CONVERSATION, dm_recruiter_id: 8 } },
  });
  try {
    await assert.rejects(
      mirrorService.handleTelegramSmsReply(telegram, {
        telegramChatId: '5001', replyToMessageId: 70, replyText: 'hello', userReplyMessageId: 73,
      }),
      (err) => err.statusCode === 403,
    );
    await assert.rejects(
      mirrorService.handleTelegramSmsReply(telegram, {
        telegramChatId: '5001', replyToMessageId: 99, replyText: 'hello', userReplyMessageId: 74,
      }),
      (err) => err.statusCode === 404,
    );
    assert.deepEqual(calls.asRecruiter, []);
  } finally { restore(); }
});

test('a candidate\'s text to a linked number is copied privately, before any after-hours answer', async () => {
  const { mirrorService, calls, restore } = load();
  try {
    await mirrorService.registerSmsMirror({
      telegramChatId: GROUP,
      telegramMessageId: 320,
      driverPhone: '+15550001111',
      smsBody: 'Yes I am interested',
      sourceType: 'inbound_rc',
      toNumber: '+1 (555) 777-0000',
    });
    assert.deepEqual(calls.copied, [{ chatId: '5001', fromChatId: GROUP, messageId: 320 }], 'a copy, photos and all');
    assert.deepEqual(calls.order, ['copy', 'afterHours']);
    assert.deepEqual(calls.links, [{
      telegramChatId: '5001', telegramMessageId: 601, mirrorId: 901, recruiterId: 7,
    }]);

    // The shared number is no recruiter's: the group only.
    await mirrorService.registerSmsMirror({
      telegramChatId: GROUP,
      telegramMessageId: 321,
      driverPhone: '+15550002222',
      smsBody: 'hi',
      sourceType: 'inbound_rc',
      toNumber: '+14704804679',
    });
    assert.equal(calls.copied.length, 1);
  } finally { restore(); }
});
