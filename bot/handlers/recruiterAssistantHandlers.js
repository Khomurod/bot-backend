'use strict';

/**
 * Recruiter Assistant in the Wenze bot's private chat: `/recruiter` shows the
 * owner the status card; its Pause / Resume / Refresh buttons act on it. The
 * owner's words, /learn and /forget go to services/recruiterAssistant/conversation.js.
 * The decisions live in services/recruiterAssistant/ownerControl.js.
 *
 * Registered before the anonymous-feedback flow and the survey catch-all
 * (bot/bot.js; tests/recruiterAssistantBot.test.js asserts the order).
 * CANNOT THROW: a rejection would reach index.js's unhandledRejection and stop
 * the process. A stranger's /recruiter is consumed and answered with nothing.
 */

const ownerControl = require('../../services/recruiterAssistant/ownerControl');
const approvalService = require('../../services/recruiterAssistant/approvals');
const conversationService = require('../../services/recruiterAssistant/conversation');
const settingsStore = require('../../database/recruiterAssistant/settings');
const { withStatus } = require('../../lib/recruiterAssistant/messages');
const { parseTeaching } = require('../../lib/recruiterAssistant/learn');

/** The bot's own message the owner answered (a draft notice), kept with a lesson. */
function repliedBotText(ctx) {
  const replied = ctx.message?.reply_to_message;
  if (!replied || !replied.from?.is_bot) return null;
  if (ctx.botInfo?.id && String(replied.from.id) !== String(ctx.botInfo.id)) return null;
  return replied.text || replied.caption || null;
}

function registerRecruiterAssistantHandlers(bot, {
  control = ownerControl, approvals = approvalService, conversation = conversationService, settings = settingsStore,
} = {}) {
  bot.command('recruiter', async (ctx) => {
    try {
      const out = await control.statusFor({ telegramUserId: ctx.from?.id, chatType: ctx.chat?.type });
      if (!out) return;
      await ctx.reply(out.text, { reply_markup: out.replyMarkup });
    } catch (err) {
      console.error('[RA] /recruiter failed:', err?.code || err?.message || String(err));
    }
  });

  bot.action(control.CALLBACK_PATTERN, async (ctx) => {
    let out = { text: 'Something went wrong, so nothing changed.', alert: true };
    try {
      out = await control.press({
        data: ctx.callbackQuery?.data, telegramUserId: ctx.from?.id, chatType: ctx.chat?.type,
      });
    } catch (err) {
      console.error('[RA] button failed:', err?.code || err?.message || String(err));
    }
    if (out.edit) {
      try {
        await ctx.editMessageText(out.edit.text, { reply_markup: out.edit.replyMarkup });
      } catch { /* unchanged text or too old to edit; the answer below still says it */ }
    }
    try {
      await ctx.answerCbQuery(String(out.text || '').slice(0, 200), { show_alert: Boolean(out.alert) });
    } catch { /* too old to answer */ }
  });

  // The owner's plain words in the private chat go to the assistant (migration
  // 0118), and so do /learn and /forget (migration 0120): a lesson sent as a
  // reply to a draft keeps that draft with it. Any other command, anything
  // else, and anyone else, falls through untouched.
  bot.on('text', async (ctx, next) => {
    const text = ctx.message?.text || '';
    if (ctx.chat?.type !== 'private') return next();
    if (text.startsWith('/') && !parseTeaching(text)) return next();
    let s;
    try {
      s = await settings.getSettings();
    } catch (err) {
      console.error('[RA] owner text: settings unreadable:', err?.code || err?.message || String(err));
      return next();
    }
    if (!s.ownerTelegramId || !s.ownerVerifiedAt || String(ctx.from?.id) !== String(s.ownerTelegramId)) return next();
    try {
      await ctx.sendChatAction('typing').catch(() => {});
      await conversation.fromOwner({ channel: 'bot', text, context: repliedBotText(ctx), telegram: ctx.telegram });
    } catch (err) {
      console.error('[RA] owner text failed:', err?.code || err?.message || String(err));
    }
    return undefined;
  });

  // ✅ Apply / ✖ Cancel on a change the assistant proposed.
  bot.action(conversation.PROPOSAL_PATTERN, async (ctx) => {
    let out = { text: 'Something went wrong, so nothing changed.' };
    const m = conversation.PROPOSAL_PATTERN.exec(ctx.callbackQuery?.data || '');
    try {
      out = await conversation.decide({
        id: m[1],
        approve: m[2] === 'y',
        bot: { telegramUserId: ctx.from?.id, chatType: ctx.chat?.type, messageId: ctx.callbackQuery?.message?.message_id },
      });
    } catch (err) {
      console.error('[RA] proposal button failed:', err?.code || err?.message || String(err));
    }
    if (out.text) {
      try {
        await ctx.editMessageText(`${ctx.callbackQuery?.message?.text || ''}\n\n• ${out.text}`.slice(0, 4000));
      } catch { /* too old or unchanged */ }
    }
    try {
      await ctx.answerCbQuery(String(out.text || '').slice(0, 200));
    } catch { /* too old to answer */ }
  });

  // Stage 3: ✅ Send / ✖ Skip on a draft (services/recruiterAssistant/approvals.js).
  // A question the assistant asked back (migration 0123): the owner's option.
  bot.action(conversation.CHOICE_PATTERN, async (ctx) => {
    let out = { text: 'Something went wrong, so nothing was chosen.' };
    const m = conversation.CHOICE_PATTERN.exec(ctx.callbackQuery?.data || '');
    try {
      out = await conversation.choose({
        id: m[1],
        n: Number(m[2]),
        telegram: ctx.telegram,
        bot: { telegramUserId: ctx.from?.id, chatType: ctx.chat?.type, messageId: ctx.callbackQuery?.message?.message_id },
      });
    } catch (err) {
      console.error('[RA] choice button failed:', err?.code || err?.message || String(err));
    }
    if (out.ok) {
      try {
        await ctx.editMessageText(`${ctx.callbackQuery?.message?.text || ''}\n\n• ${out.text}`.slice(0, 4000));
      } catch { /* too old or unchanged */ }
    }
    try {
      await ctx.answerCbQuery(String(out.text || '').slice(0, 200));
    } catch { /* too old to answer */ }
  });

  bot.action(approvals.CALLBACK_PATTERN, async (ctx) => {
    let out = { text: 'Something went wrong, so nothing changed.', alert: true };
    try {
      out = await approvals.press({
        data: ctx.callbackQuery?.data,
        telegramUserId: ctx.from?.id,
        chatType: ctx.chat?.type,
        messageId: ctx.callbackQuery?.message?.message_id,
      });
    } catch (err) {
      console.error('[RA] approval button failed:', err?.code || err?.message || String(err));
    }
    if (out.status) {
      try {
        await ctx.editMessageText(withStatus(ctx.callbackQuery?.message?.text, out.status));
      } catch { /* unchanged or too old to edit; the answer below still says it */ }
    }
    try {
      await ctx.answerCbQuery(String(out.text || '').slice(0, 200), { show_alert: Boolean(out.alert) });
    } catch { /* too old to answer */ }
  });
}

module.exports = { registerRecruiterAssistantHandlers };
