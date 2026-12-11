'use strict';

/**
 * Recruiter Assistant: the owner's `/recruiter` card and its Pause / Resume
 * and mode buttons (Shadow, Ask me first, Auto, Off) in the Wenze bot's
 * private chat. Pause and Off stop sending at once, Auto included. docs/architecture/recruiter-assistant.md
 * → Owner control in Telegram.
 *
 * Obeyed only from the saved owner's numeric Telegram id, in a private chat
 * (docs/architecture/control-channel.md rule 2: a username is never evidence,
 * being in a chat is not authorisation). Anyone else gets nothing.
 * A button carries only a one-letter code; pausing twice is still paused.
 */

const settingsStore = require('../../database/recruiterAssistant/settings');
const eventsStore = require('../../database/recruiterAssistant/events');
const { statusText } = require('../../lib/recruiterAssistant/messages');
const trustStore = require('../../database/recruiterAssistant/trust');
const workerService = require('./worker');

const CALLBACK_PATTERN = /^rast:(?:[prs]|m[saou])$/;
const MODE_CODES = { ms: 'shadow', ma: 'ask', mu: 'auto', mo: 'off' };

function keyboard(settings) {
  const toggle = settings.paused
    ? { text: '▶️ Resume', callback_data: 'rast:r' }
    : { text: '⏸ Pause', callback_data: 'rast:p' };
  const modes = [
    { text: '🕶 Shadow', callback_data: 'rast:ms' },
    { text: '🤖 Ask me first', callback_data: 'rast:ma' },
    { text: '⚡ Auto', callback_data: 'rast:mu' },
    { text: '⛔ Off', callback_data: 'rast:mo' },
  ].filter((b) => MODE_CODES[b.callback_data.slice(5)] !== settings.mode);
  return { inline_keyboard: [[toggle, { text: '🔄 Refresh', callback_data: 'rast:s' }], modes] };
}

function isOwner(settings, telegramUserId, chatType) {
  return Boolean(settings.ownerTelegramId)
    && chatType === 'private'
    && String(telegramUserId || '') === String(settings.ownerTelegramId);
}

async function card(settings, worker = workerService) {
  const spent = settings.tableMissing ? 0 : await eventsStore.spentToday(settings.timezone);
  const streaks = settings.tableMissing ? null : await trustStore.streaks().catch(() => null);
  return { text: statusText(settings, worker.workerStatus(), spent, streaks), replyMarkup: keyboard(settings) };
}

/** `/recruiter`: the status card for the owner, null for anyone else. */
async function statusFor({ telegramUserId, chatType }) {
  const settings = await settingsStore.getSettings({ fresh: true });
  if (!isOwner(settings, telegramUserId, chatType)) return null;
  return card(settings);
}

/**
 * A press on the card. @returns {{text: string, edit?: object, alert?: boolean}}
 * where `edit` is the refreshed card; a stranger gets an empty toast.
 */
async function press({ data, telegramUserId, chatType, worker = workerService }) {
  if (!CALLBACK_PATTERN.test(String(data || ''))) return { text: '' };
  let settings = await settingsStore.getSettings({ fresh: true });
  if (!isOwner(settings, telegramUserId, chatType)) return { text: '' };
  const code = String(data).slice(5);
  let text = 'Up to date.';
  if (MODE_CODES[code]) {
    try {
      settings = await settingsStore.updateSettings({ mode: MODE_CODES[code] }, null);
      await worker.reconcileRecruiterAssistant('settings');
      text = `Mode: ${MODE_CODES[code]}.`;
    } catch (err) {
      if (!(err instanceof settingsStore.RecruiterAssistantSettingsError)) throw err;
      return { text: err.message.slice(0, 190), alert: true, edit: await card(settings) };
    }
  } else if (code === 'p') {
    settings = await settingsStore.setPaused(true);
    text = 'Paused. Nothing is decided until you press Resume.';
  } else if (code === 'r') {
    settings = await settingsStore.setPaused(false);
    text = 'Resumed.';
  }
  return { text, edit: await card(settings) };
}

module.exports = { CALLBACK_PATTERN, statusFor, press, isOwner, keyboard, MODE_CODES };
