'use strict';

/**
 * Recruiter Assistant: the owner talks to it in plain words, on the settings
 * page or in the Wenze bot's private chat (migration 0118).
 * docs/architecture/recruiter-assistant.md → Talking to the assistant.
 *
 * - The owner's message is stored, and the worker (which holds the model) is
 *   woken: it waits on GET /inbox (long poll), so an answer starts at once
 *   without polling the database every few seconds.
 * - The worker answers with words and, when the owner asked for a change, a
 *   PROPOSAL from a closed list (lib/recruiterAssistant/proposals.js). It is
 *   checked here again, and applied only after the owner's ✅.
 * - With the worker not running, the owner is told so at once, in words.
 * - Answers to a bot message go back to the bot chat; page messages are read by
 *   the page.
 * - "/learn ...", "... /learn" and "/forget N" are the owner teaching, not
 *   words for the model: they are carried out here at once (learning.js), with
 *   the worker running or not.
 */

const { EventEmitter } = require('events');
const settingsStore = require('../../database/recruiterAssistant/settings');
const eventsStore = require('../../database/recruiterAssistant/events');
const messagesStore = require('../../database/recruiterAssistant/messages');
const { normaliseProposal, rulesAfter, describeProposal } = require('../../lib/recruiterAssistant/proposals');
const { parseTeaching } = require('../../lib/recruiterAssistant/learn');
const { safeSend } = require('../telegramHtml');
const workerService = require('./worker');
const learning = require('./learning');
const ownerActs = require('./ownerActs');
const uploads = require('./uploads');

const PROPOSAL_PATTERN = /^rasp:(\d{1,18}):([yn])$/;
const MAX_WAIT_SECONDS = 25;
const wake = new EventEmitter();
wake.setMaxListeners(20);

const NOT_RUNNING = 'The assistant is not running, so it cannot answer yet. Switch it on (Shadow or Ask me first) '
  + 'on the settings page, or with the buttons under /recruiter in the Wenze bot.';

function proposalKeyboard(messageId) {
  return {
    inline_keyboard: [[
      { text: '✅ Apply', callback_data: `rasp:${messageId}:y` },
      { text: '✖ Cancel', callback_data: `rasp:${messageId}:n` },
    ]],
  };
}

function answerText(row) {
  const parts = [row.text];
  if (row.proposal) parts.push(describeProposal(row.proposal));
  return parts.join('\n\n').slice(0, 3900);
}

const CHOICE_PATTERN = /^rach:(\d{1,18}):([0-4])$/;

/** A question the assistant asked back (migration 0123): one button per option. */
function choiceKeyboard(row) {
  return { inline_keyboard: row.choices.map((c, n) => [{ text: String(c.label).slice(0, 60), callback_data: `rach:${row.id}:${n}` }]) };
}

/** The worker's options, checked: 2 to 5, each a short label and a value. */
function cleanChoices(list) {
  if (!Array.isArray(list)) return null;
  const out = list.slice(0, 5)
    .map((c) => ({ label: String(c?.label || '').trim().slice(0, 80), value: String(c?.value || '').trim().slice(0, 200) }))
    .filter((c) => c.label);
  return out.length >= 2 ? out : null;
}

/** Send an answer to the bot chat when the question came from there. Never throws. */
async function deliver(telegram, settings, row) {
  if (!row || row.channel !== 'bot' || !telegram || !settings.ownerTelegramId) return;
  const extra = { link_preview_options: { is_disabled: true } };
  if (row.proposal && row.proposalStatus === 'proposed') extra.reply_markup = proposalKeyboard(row.id);
  else if (row.choices && row.chosen === null) extra.reply_markup = choiceKeyboard(row);
  try {
    const sent = await safeSend(() => telegram.sendMessage(settings.ownerTelegramId, answerText(row), extra), { maxAttempts: 3 });
    if (Number.isInteger(sent?.message_id)) await messagesStore.setBotMessageId(row.id, sent.message_id);
  } catch (err) {
    console.warn(`[RA] could not answer the owner in the bot (${err?.response?.error_code || err?.code || 'error'})`);
  }
}

/**
 * The owner wrote. `context` is the text of the assistant's message the owner
 * answered in the bot (a draft), kept with a lesson so it is clear what it was about.
 * @returns the stored message (and the answer, when it is given here at once).
 */
async function fromOwner({ channel, text, context = null, telegram = null, worker = workerService, upload = null }) {
  const clean = String(text || '').trim() || (upload ? 'send to hiring' : '');
  if (!clean) return null;
  const message = await messagesStore.addOwnerMessage(channel, clean, context);
  const teaching = parseTeaching(clean);
  // 11 December 2026: photos the owner gave it (uploads.js, memory only), or his answer to "who is it from?".
  if (!teaching) uploads.link(message.id, upload);
  if (teaching) {
    // Answered here either way: a lesson that could not be saved must not reach the model as words.
    let words;
    let status = 'answered';
    try {
      words = await learning.teach(teaching, { channel, context });
    } catch (err) {
      console.error('[RA] lesson not saved:', err?.code || err?.message || String(err));
      words = 'I could not save that just now, so nothing was learned or removed. Please send it again.';
      status = 'failed';
    }
    const reply = await messagesStore.answerDirectly(message.id, words, status);
    await deliver(telegram, await settingsStore.getSettings(), reply);
    return { message, reply };
  }
  if (!worker.workerStatus().running) {
    const reply = await messagesStore.answerDirectly(message.id, NOT_RUNNING);
    await deliver(telegram, await settingsStore.getSettings(), reply);
    return { message, reply };
  }
  wake.emit('message');
  return { message, reply: null };
}

function waitForMessage(seconds) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); wake.off('message', done); resolve(); };
    const timer = setTimeout(done, seconds * 1000);
    timer.unref?.();
    wake.once('message', done);
  });
}

/** What the model is given besides the owner's words: the state of things, never a credential. */
async function contextForWorker() {
  const s = await settingsStore.getSettings();
  const [spentTodayUsd, recent, history, learned, acts] = await Promise.all([
    eventsStore.spentToday(s.timezone),
    eventsStore.listRecent(25),
    messagesStore.recent(12),
    learning.overview(),
    // 11 December 2026: what the owner may act on in words (ownerActs.js); unreadable, it is simply not offered.
    ownerActs.forContext().catch(() => ({ waitingDrafts: [], sentByApp: [] })),
  ]);
  return {
    settings: {
      mode: s.mode, paused: s.paused, timezone: s.timezone, schedule: s.schedule, model: s.model,
      dailyBudgetUsd: s.dailyBudgetUsd, scanIntervalMinutes: s.scanIntervalMinutes,
      scanFolderId: s.scanFolderId, watchFolderId: s.watchFolderId, scanChatIds: s.scanChatIds,
      watchChatIds: s.watchChatIds, maxCpm: s.maxCpm, minExperienceYears: s.minExperienceYears,
      maxDriverAge: s.maxDriverAge, maxPercentPay: s.maxPercentPay, maxFeeUsd: s.maxFeeUsd,
      notifyDrafts: s.notifyDrafts, hourlySendCap: s.hourlySendCap, approvalMinutes: s.approvalMinutes,
      autoMinConfidence: s.autoMinConfidence, cascadeTrial: s.cascadeTrial, hiringChatId: s.hiringChatId,
      contacts: s.contacts,
      rulesText: s.rulesText,
    },
    folders: s.telegramInfo?.folders || [],
    spentTodayUsd,
    recentDecisions: recent.map((e) => ({
      at: e.createdAt, chat: e.chatTitle, outcome: e.outcome, action: e.action, status: e.status,
      messages: e.draft?.messages || [], reason: e.reason, costUsd: e.costUsd,
    })),
    conversation: history.map((m) => ({ role: m.role, text: m.text })),
    lessons: learned.lessons.map((l) => ({ id: l.id, text: l.text, at: l.createdAt })),
    pastAnswersLearned: learned.examples.count,
    waitingDrafts: acts.waitingDrafts,
    sentByApp: acts.sentByApp,
  };
}

/** GET /inbox: the owner's new messages (claimed once), waiting up to `wait` seconds for one. */
async function claimForWorker({ wait = 0 } = {}) {
  let messages = await messagesStore.claimPending(3);
  if (!messages.length && wait > 0) {
    await waitForMessage(Math.min(MAX_WAIT_SECONDS, Number(wait) || 0));
    messages = await messagesStore.claimPending(3);
  }
  if (!messages.length) return { messages: [] };
  return {
    messages: messages.map((m) => ({ id: m.id, text: m.text, channel: m.channel, context: m.context, upload: uploads.forMessage(m.id) })),
    context: await contextForWorker(),
  };
}

/** The worker's answer. A proposal that fails the checks is dropped and the reason added to the words. */
async function answerFromWorker(ownerMessageId, { text, change, choices } = {}, { telegram = null } = {}) {
  if (!/^\d{1,18}$/.test(String(ownerMessageId))) {
    const err = new Error('invalid answer');
    err.statusCode = 400;
    throw err;
  }
  const settings = await settingsStore.getSettings({ fresh: true });
  let words = String(text || '').trim() || 'Done.';
  const { proposal, error } = normaliseProposal(change, settings.rulesText);
  if (error) words += `\n\n(I could not prepare that change: ${error})`;
  const row = await messagesStore.answer(String(ownerMessageId), words, proposal || null, proposal ? null : cleanChoices(choices));
  if (row) await deliver(telegram, settings, row);
  return { answered: Boolean(row), proposal: Boolean(row?.proposal) };
}

/**
 * The owner's ✅ / ✖ on a proposal (page: an administrator; bot: only the
 * owner, in the private chat, on the message it was shown in).
 * @returns {Promise<{text: string, ok: boolean}>}
 */
async function decide({ id, approve, adminId = null, bot = null, worker = workerService }) {
  const row = await messagesStore.getMessage(id);
  if (!row || !row.proposal) return { ok: false, text: 'Nothing to apply.' };
  if (bot) {
    const s = await settingsStore.getSettings({ fresh: true });
    const isOwner = s.ownerTelegramId && bot.chatType === 'private' && String(bot.telegramUserId) === String(s.ownerTelegramId);
    if (!isOwner || String(row.botMessageId) !== String(bot.messageId)) return { ok: false, text: '' };
  }
  const moved = await messagesStore.decideProposal(id, approve);
  if (!moved) return { ok: false, text: `Already answered (${row.proposalStatus}).` };
  if (moved.proposalStatus === 'expired') return { ok: false, text: 'Too old: nothing was changed. Ask again.' };
  if (moved.proposalStatus === 'rejected') return { ok: true, text: 'Cancelled: nothing was changed.' };
  try {
    const current = await settingsStore.getSettings({ fresh: true });
    const after = rulesAfter(current.rulesText, moved.proposal);
    if (after.error) throw Object.assign(new Error(after.error), { statusCode: 400 });
    const patch = { ...moved.proposal.settings, ...(after.text !== null ? { rulesText: after.text } : {}) };
    await settingsStore.updateSettings(patch, adminId);
    await worker.reconcileRecruiterAssistant('settings');
    return { ok: true, text: 'Applied.' };
  } catch (err) {
    await messagesStore.markProposalFailed(id);
    if (err.statusCode === 400) return { ok: false, text: `Not applied: ${err.message}` };
    throw err;
  }
}

/**
 * The owner pressed an option of a question the assistant asked back
 * (migration 0123): once, by the owner (in the bot: in the private chat, on
 * that very message). The choice goes to the assistant as the owner's next
 * message, with the question, so it can carry on.
 * @returns {Promise<{ok: boolean, text: string}>}
 */
async function choose({ id, n, bot = null, telegram = null, worker = workerService }) {
  const row = await messagesStore.getMessage(id);
  if (!row || !row.choices) return { ok: false, text: '' };
  if (bot) {
    const s = await settingsStore.getSettings({ fresh: true });
    const isOwner = s.ownerTelegramId && bot.chatType === 'private' && String(bot.telegramUserId) === String(s.ownerTelegramId);
    if (!isOwner || String(row.botMessageId) !== String(bot.messageId)) return { ok: false, text: '' };
  }
  const moved = await messagesStore.choose(id, n);
  if (!moved) return { ok: false, text: 'Already answered.' };
  const picked = moved.choices[n];
  await fromOwner({
    channel: row.channel,
    text: picked.label,
    context: `Your question: ${row.text}\nThe owner chose: ${picked.label} (${picked.value})`,
    telegram,
    worker,
  });
  return { ok: true, text: `Chosen: ${picked.label}` };
}

/** Owner messages nobody answered (the worker stopped meanwhile) are answered in words. */
async function answerStuck({ telegram = null } = {}) {
  const settings = await settingsStore.getSettings();
  for (const m of await messagesStore.stuck(10)) {
    const reply = await messagesStore.answerDirectly(m.id, 'I could not answer that (the assistant was restarting). Please write it again.');
    await deliver(telegram, settings, reply);
  }
}

/**
 * A proposal nobody asked for (the weekly digest, digest.js): checked like any proposal, stored,
 * and shown in the bot with ✅ / ✖. @returns {Promise<boolean>} whether it was proposed
 */
async function proposeUnasked({ text, change, telegram = null }) {
  const settings = await settingsStore.getSettings();
  const { proposal } = normaliseProposal(change, settings.rulesText);
  if (!proposal) return false;
  const row = await messagesStore.proposeUnasked(text, proposal);
  await deliver(telegram, settings, row);
  return true;
}

module.exports = {
  proposeUnasked,
  PROPOSAL_PATTERN, CHOICE_PATTERN, fromOwner, choose, claimForWorker, answerFromWorker, decide, answerStuck, contextForWorker, answerText,
};
