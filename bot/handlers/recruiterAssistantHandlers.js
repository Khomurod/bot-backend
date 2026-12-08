'use strict';

/**
 * Recruiter Assistant in the Wenze bot's private chat: `/recruiter` shows the
 * owner the status card; its Pause / Resume / Refresh buttons act on it.
 * The decisions live in services/recruiterAssistant/ownerControl.js.
 *
 * Registered before the anonymous-feedback flow and the survey catch-all
 * (bot/bot.js; tests/recruiterAssistantBot.test.js asserts the order).
 * CANNOT THROW: a rejection would reach index.js's unhandledRejection and stop
 * the process. A stranger's /recruiter is consumed and answered with nothing.
 */

const ownerControl = require('../../services/recruiterAssistant/ownerControl');
const approvalService = require('../../services/recruiterAssistant/approvals');
const { withStatus } = require('../../lib/recruiterAssistant/messages');

function registerRecruiterAssistantHandlers(bot, { control = ownerControl, approvals = approvalService } = {}) {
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

  // Stage 3: ✅ Send / ✖ Skip on a draft (services/recruiterAssistant/approvals.js).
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
