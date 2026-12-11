'use strict';

/**
 * /api/internal/recruiter-assistant/* — the Recruiter Assistant worker's only
 * way to read its settings and keep anything (it has no database access).
 * docs/architecture/recruiter-assistant.md → The shape.
 *
 * TWO GATES, both required: the request must come from this machine's
 * loopback address (the TCP peer, not a forwarded header), and carry the token
 * the hub generated when it spawned the worker that is running now. A request
 * from the internet through the proxy fails the first; a stale or guessed
 * token fails the second. Both answer 404, so the routes do not advertise
 * themselves.
 */

const express = require('express');
const settingsStore = require('../../database/recruiterAssistant/settings');
const eventsStore = require('../../database/recruiterAssistant/events');
const cursorsStore = require('../../database/recruiterAssistant/cursors');
const workerService = require('../../services/recruiterAssistant/worker');
const { recordWorkerEvent, WorkerEventError } = require('../../services/recruiterAssistant/events');
const approvals = require('../../services/recruiterAssistant/approvals');
const conversation = require('../../services/recruiterAssistant/conversation');
const learning = require('../../services/recruiterAssistant/learning');
const digest = require('../../services/recruiterAssistant/digest');
const replay = require('../../services/recruiterAssistant/replay');
const safetySettings = require('../../database/safetyApprovals/settings');
const openedChats = require('../../database/recruiterAssistant/openedChats');
const report = require('../../database/recruiterAssistant/report');
const ownerActs = require('../../services/recruiterAssistant/ownerActs');
const uploads = require('../../services/recruiterAssistant/uploads');
const { normaliseTelegramInfo } = require('../../lib/recruiterAssistant/telegramInfo');

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const CHAT_ID = /^-?[1-9]\d{0,18}$/;
const MESSAGE_ID = /^[1-9]\d{0,18}$/;

/** What the worker is told: everything it needs to decide, and no credential. */
function workerView(s, spentTodayUsd, refreshTelegram = false, lessonsText = '', openedChatIds = []) {
  return {
    mode: s.mode,
    paused: s.paused,
    timezone: s.timezone,
    schedule: s.schedule,
    model: s.model,
    dailyBudgetUsd: s.dailyBudgetUsd,
    scanIntervalMinutes: s.scanIntervalMinutes,
    scanChatIds: s.scanChatIds,
    watchFolderId: s.watchFolderId,
    scanFolderId: s.scanFolderId,
    contacts: s.contacts,
    watchChatIds: s.watchChatIds,
    rulesText: s.rulesText,
    lessonsText,
    maxCpm: s.maxCpm,
    minExperienceYears: s.minExperienceYears,
    maxDriverAge: s.maxDriverAge,
    maxPercentPay: s.maxPercentPay,
    maxFeeUsd: s.maxFeeUsd,
    hourlySendCap: s.hourlySendCap,
    // The cascade's bar is the owner's Auto bar (migration 0121); the trial is 0122.
    autoMinConfidence: s.autoMinConfidence,
    cascadeTrial: s.cascadeTrial,
    // Migration 0123: the owner's HIRING command.
    hiringChatId: s.hiringChatId,
    hiringTagText: s.hiringTagText,
    // Migration 0124: the private chats it opened itself, read like the folder.
    openedChatIds,
    spentTodayUsd,
    refreshTelegram,
  };
}

function createRecruiterAssistantInternalRouter({ telegram = null, worker = workerService } = {}) {
  const router = express.Router();

  router.use((req, res, next) => {
    const peer = req.socket?.remoteAddress || '';
    if (!LOOPBACK.has(peer) || !worker.isWorkerToken(req.headers['x-ra-token'])) {
      return res.status(404).json({ error: 'Not found' });
    }
    return next();
  });

  const fail = (res, err, what) => {
    if (err instanceof WorkerEventError) return res.status(400).json({ error: `invalid ${err.message}` });
    console.error(`[RA] internal ${what} failed:`, err.code || err.message);
    return res.status(500).json({ error: `${what} failed` });
  };

  router.get('/settings', async (req, res) => {
    try {
      const s = await settingsStore.getSettings();
      const [spent, lessonsText, opened, safety] = await Promise.all([
        eventsStore.spentToday(s.timezone), learning.lessonsForWorker(), openedChats.activeChatIds().catch(() => []),
        safetySettings.getSafetyApprovalSettings().catch(() => null),
      ]);
      // Migration 0127: only the Safety people ticked in Safety Approvals count as Safety's answer
      // (safety_relay.py); null when the list cannot be read, and then a relay waits for the owner's ✅.
      const safetyUserIds = safety && Array.isArray(safety.safetyUserIds) ? safety.safetyUserIds : null;
      return res.json({ ...workerView(s, spent, worker.refreshRequested(), lessonsText, opened), safetyUserIds });
    } catch (err) {
      return fail(res, err, 'settings');
    }
  });

  router.get('/cursors', async (req, res) => {
    try {
      return res.json({ cursors: await cursorsStore.getCursors() });
    } catch (err) {
      return fail(res, err, 'cursors');
    }
  });

  router.put('/cursors', async (req, res) => {
    const chatId = String(req.body?.chatId ?? '');
    const lastMessageId = String(req.body?.lastMessageId ?? '');
    if (!CHAT_ID.test(chatId) || !MESSAGE_ID.test(lastMessageId)) {
      return res.status(400).json({ error: 'invalid cursor' });
    }
    try {
      const advanced = await cursorsStore.advanceCursor(chatId, lastMessageId);
      // The owner wrote the chat's newest message: drafts answering earlier messages are retired (9 December 2026).
      if (req.body?.ownerAnswered === true) await approvals.supersede(chatId, { ownerMessageId: lastMessageId }, { telegram });
      return res.json({ lastMessageId: advanced });
    } catch (err) {
      return fail(res, err, 'cursor');
    }
  });

  router.post('/events', async (req, res) => {
    try {
      return res.json(await recordWorkerEvent(req.body, { telegram }));
    } catch (err) {
      return fail(res, err, 'event');
    }
  });

  // Stage 3: the drafts the owner approved, each claimed once.
  router.get('/approved', async (req, res) => {
    try {
      return res.json({ items: await approvals.claimForWorker({ telegram }) });
    } catch (err) {
      return fail(res, err, 'approved');
    }
  });

  router.post('/events/:id/result', async (req, res) => {
    try {
      const moved = await approvals.reportFromWorker(req.params.id, req.body || {}, { telegram });
      return res.json({ moved });
    } catch (err) {
      if (err.statusCode === 400) return res.status(400).json({ error: 'invalid result' });
      return fail(res, err, 'result');
    }
  });

  // The owner's words to the assistant (migration 0118): a long poll, so an
  // answer starts at once without asking the database every few seconds.
  router.get('/inbox', async (req, res) => {
    try {
      const wait = Math.max(0, Math.min(25, Number(req.query.wait) || 0));
      return res.json(await conversation.claimForWorker({ wait }));
    } catch (err) {
      return fail(res, err, 'inbox');
    }
  });

  router.post('/chat/:id/answer', async (req, res) => {
    try {
      return res.json(await conversation.answerFromWorker(req.params.id, req.body || {}, { telegram }));
    } catch (err) {
      if (err.statusCode === 400) return res.status(400).json({ error: 'invalid answer' });
      return fail(res, err, 'answer');
    }
  });

  // Learning (migration 0120): the owner's past answers the worker read from
  // Telegram, and what it must never learn from (messages the assistant sent).
  router.get('/examples', async (req, res) => {
    try {
      return res.json(await learning.examplesForWorker());
    } catch (err) {
      return fail(res, err, 'examples');
    }
  });

  router.post('/examples', async (req, res) => {
    try {
      return res.json(await learning.addFromWorker(req.body));
    } catch (err) {
      if (err instanceof learning.ExamplesError) return res.status(400).json({ error: 'invalid examples' });
      return fail(res, err, 'examples');
    }
  });

  // Migration 0127: the weekly digest of the owner's patterns (proposals with ✅), and where the app
  // built a HIRING post, so Safety's decision on it goes back to that chat (safety_relay.py).
  router.get('/digest', async (req, res) => {
    try {
      return res.json(await digest.forWorker());
    } catch (err) {
      return fail(res, err, 'digest');
    }
  });

  router.post('/digest', async (req, res) => {
    try {
      return res.json(await digest.fromWorker(req.body || {}, { telegram }));
    } catch (err) {
      if (err.statusCode === 400) return res.status(400).json({ error: 'invalid digest' });
      return fail(res, err, 'digest');
    }
  });

  // Migration 0128: a paid replay a super admin queued, run by the worker without recording or sending.
  router.get('/replay', async (req, res) => {
    try {
      return res.json(await replay.forWorker());
    } catch (err) {
      return fail(res, err, 'replay');
    }
  });

  router.post('/replay/:id', async (req, res) => {
    try {
      return res.json(await replay.fromWorker(req.params.id, req.body || {}));
    } catch (err) {
      if (err instanceof replay.ReplayError) return res.status(400).json({ error: 'invalid replay' });
      return fail(res, err, 'replay');
    }
  });

  // The day so far, for the owner's "today's report" (lookup.py); read only.
  router.get('/report', async (req, res) => {
    try {
      const settings = await settingsStore.getSettings();
      return res.json(await report.today(settings.timezone));
    } catch (err) {
      return fail(res, err, 'report');
    }
  });

  // The owner's words on drafts waiting for ✅ (ownerActs.js): only for the owner's message being answered.
  router.post('/drafts', async (req, res) => {
    try {
      return res.json(await ownerActs.draftsFromWorker(req.body || {}, { telegram }));
    } catch (err) {
      if (err instanceof ownerActs.OwnerActError) return res.status(400).json({ error: err.message });
      return fail(res, err, 'drafts');
    }
  });

  // Photos the owner gave it (uploads.js): in memory only, read by the worker to post them; never logged.
  router.get('/uploads/:id/:n', async (req, res) => {
    if (!uploads.ID.test(req.params.id) || !/^\d{1,2}$/.test(req.params.n)) return res.status(400).json({ error: 'invalid upload' });
    try {
      const f = await uploads.file(req.params.id, Number(req.params.n), { telegram });
      if (!f) return res.status(404).json({ error: 'gone' });
      return res.json({ mime: f.mime, data: f.data.toString('base64') });
    } catch (err) {
      return fail(res, err, 'upload');
    }
  });

  router.post('/uploads/:id/:what', (req, res) => {
    if (!uploads.ID.test(req.params.id) || !['asking', 'drop'].includes(req.params.what)) return res.status(400).json({ error: 'invalid upload' });
    const ok = req.params.what === 'asking' ? uploads.asking(req.params.id) : uploads.drop(req.params.id);
    return res.json({ ok });
  });

  router.get('/hiring-source', async (req, res) => {
    const card = String(req.query.card || '');
    if (!/^[1-9]\d{0,18}$/.test(card)) return res.status(400).json({ error: 'invalid card' });
    try {
      const settings = await settingsStore.getSettings();
      if (!settings.hiringChatId) return res.json({ source: null });
      return res.json({ source: await eventsStore.hiringSource(settings.hiringChatId, card) });
    } catch (err) {
      return fail(res, err, 'hiring source');
    }
  });

  // Who is logged in and the folders (migration 0117), for the settings page.
  router.post('/telegram-info', async (req, res) => {
    const info = normaliseTelegramInfo(req.body);
    if (!info) return res.status(400).json({ error: 'invalid telegram info' });
    try {
      await settingsStore.saveTelegramInfo(info);
      worker.noteTelegramInfo();
      return res.json({ ok: true });
    } catch (err) {
      return fail(res, err, 'telegram info');
    }
  });

  router.post('/heartbeat', (req, res) => {
    worker.noteWorkerHeartbeat(req.body || {});
    return res.json({ ok: true });
  });

  return router;
}

module.exports = { createRecruiterAssistantInternalRouter, workerView };
