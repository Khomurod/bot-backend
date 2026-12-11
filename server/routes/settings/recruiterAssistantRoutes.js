'use strict';

/**
 * Recruiter Assistant — admin API (Settings → Recruiter Assistant).
 * docs/architecture/recruiter-assistant.md.
 *
 * SUPER ADMINISTRATORS ONLY, by role (`requireSuperAdmin`), on top of the
 * `admin.full_access` every settings route has: the feature acts as the
 * owner's own Telegram account, and the session stored here opens that whole
 * account — the same weight as Settings → Secrets.
 *
 * Credentials are write-only: a save takes them, a read says only whether each
 * is set. Every save asks the supervisor to make the worker match the settings
 * (start, stop or restart it); a save is also how a worker stopped on a
 * configuration problem gets a fresh chance.
 */

const express = require('express');
const multer = require('multer');
const settingsStore = require('../../../database/recruiterAssistant/settings');
const eventsStore = require('../../../database/recruiterAssistant/events');
const rules = require('../../../lib/recruiterAssistant/settingsRules');
const workerService = require('../../../services/recruiterAssistant/worker');
const conversation = require('../../../services/recruiterAssistant/conversation');
const messagesStore = require('../../../database/recruiterAssistant/messages');
const learning = require('../../../services/recruiterAssistant/learning');
const openedChats = require('../../../database/recruiterAssistant/openedChats');
const replay = require('../../../services/recruiterAssistant/replay');
const uploads = require('../../../services/recruiterAssistant/uploads');
const { requireSuperAdmin } = require('../../middleware/auth');
const { sendFailure } = require('../../middleware/failureResponse');
const { explainRefusal } = require('./truckPhotoRoutes');

const LOG = { logPrefix: '[SETTINGS API]' };
const BASE = '/recruiter-assistant';
const TEST_TEXT = '✅ The Recruiter Assistant will write to you here: what it would answer recruiters, '
  + 'what needs your decision, and when it stops. Send /recruiter to see its status.';
const PATCH_FIELDS = [
  'mode', 'paused', 'timezone', 'schedule', 'model', 'dailyBudgetUsd', 'scanIntervalMinutes',
  'scanChatIds', 'watchFolderId', 'scanFolderId', 'watchChatIds', 'rulesText', 'maxCpm', 'minExperienceYears',
  'maxDriverAge', 'maxPercentPay', 'maxFeeUsd', 'hourlySendCap', 'approvalMinutes', 'ownerTelegramId', 'notifyDrafts', 'contacts',
  'autoMinConfidence', 'cascadeTrial', 'hiringChatId', 'hiringTagText',
];

function createRecruiterAssistantSettingsRouter({ authMiddleware, telegram, worker = workerService }) {
  const router = express.Router();
  const guard = [authMiddleware, requireSuperAdmin];

  async function view() {
    const settings = await settingsStore.getSettings({ fresh: true });
    const empty = { lessons: [], examples: { count: 0, lastAdded: null, newest: null } };
    const [spentTodayUsd, recent, learned, modelStats] = settings.tableMissing
      ? [0, [], empty, null]
      : await Promise.all([
        eventsStore.spentToday(settings.timezone), eventsStore.listRecent(50), learning.overview(),
        eventsStore.modelStats(7).catch(() => null),
      ]);
    const openedCount = settings.tableMissing ? 0 : (await openedChats.activeChatIds().catch(() => [])).length;
    return {
      settings,
      missing: rules.missingToRun(settings),
      models: rules.MODELS,
      availableModes: rules.AVAILABLE_MODES,
      worker: worker.workerStatus(),
      spentTodayUsd,
      recent,
      learning: learned,
      modelStats,
      openedCount,
    };
  }

  const settingsError = (res, err, message) => {
    if (err instanceof settingsStore.RecruiterAssistantSettingsError) return res.status(400).json({ error: err.message });
    return sendFailure(res, err, { message, ...LOG });
  };

  router.get(BASE, ...guard, async (req, res) => {
    try {
      return res.json(await view());
    } catch (err) {
      return sendFailure(res, err, { message: 'Failed to read the Recruiter Assistant settings', ...LOG });
    }
  });

  router.put(BASE, ...guard, async (req, res) => {
    try {
      const body = req.body || {};
      const patch = {};
      for (const key of PATCH_FIELDS) if (body[key] !== undefined) patch[key] = body[key];
      await settingsStore.updateSettings(patch, req.admin?.id ?? null);
      await worker.reconcileRecruiterAssistant('settings');
      return res.json(await view());
    } catch (err) {
      return settingsError(res, err, 'Failed to save the Recruiter Assistant settings');
    }
  });

  router.put(`${BASE}/credentials`, ...guard, async (req, res) => {
    try {
      const body = req.body || {};
      await settingsStore.saveCredentials({
        telegramApiId: body.telegramApiId,
        telegramApiHash: body.telegramApiHash,
        telegramSession: body.telegramSession,
        anthropicKey: body.anthropicKey,
      }, req.admin?.id ?? null);
      await worker.reconcileRecruiterAssistant('settings');
      // Read who is logged in and the folders now, so they can be chosen by name.
      await worker.probeTelegram();
      return res.json(await view());
    } catch (err) {
      return settingsError(res, err, 'Failed to save the credentials');
    }
  });

  router.delete(`${BASE}/credentials`, ...guard, async (req, res) => {
    try {
      await settingsStore.clearCredentials(req.admin?.id ?? null);
      await worker.reconcileRecruiterAssistant('settings');
      return res.json(await view());
    } catch (err) {
      return settingsError(res, err, 'Failed to remove the credentials');
    }
  });

  // The conversation with the assistant (migration 0118).
  router.get(`${BASE}/chat`, ...guard, async (req, res) => {
    try {
      return res.json({ messages: await messagesStore.recent(60), running: worker.workerStatus().running });
    } catch (err) {
      return sendFailure(res, err, { message: 'Failed to read the conversation', ...LOG });
    }
  });

  router.post(`${BASE}/chat`, ...guard, async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Write something first.' });
    if (text.length > 4000) return res.status(400).json({ error: 'That is too long: at most 4000 characters.' });
    try {
      await conversation.fromOwner({ channel: 'page', text, telegram, worker });
      // The whole view too: a /learn or /forget changes the lessons on the page.
      const page = await view().catch(() => null);
      return res.json({ messages: await messagesStore.recent(60), running: worker.workerStatus().running, view: page });
    } catch (err) {
      return sendFailure(res, err, { message: 'Failed to send the message', ...LOG });
    }
  });

  // 11 December 2026: CDL and medical card photos the owner picked, to post a driver to HIRING.
  // Read into memory only (uploads.js): never written to the database, a file or a log.
  const photos = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: uploads.MAX_BYTES, files: uploads.MAX_FILES },
    fileFilter: (req, file, cb) => cb(null, uploads.IMAGES.includes(file.mimetype)),
  });
  router.post(`${BASE}/chat/photos`, ...guard, (req, res) => {
    photos.array('photos', uploads.MAX_FILES)(req, res, async (uploadErr) => {
      if (uploadErr) {
        const tooMany = uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_COUNT';
        return res.status(400).json({ error: tooMany ? `At most ${uploads.MAX_FILES} photos.` : 'Each photo must be a JPG or PNG of at most 10 MB.' });
      }
      const files = (req.files || []).map((f) => ({ mime: f.mimetype, data: f.buffer }));
      if (!files.length) return res.status(400).json({ error: 'Pick at least one JPG or PNG photo.' });
      const text = String(req.body?.text || '').trim().slice(0, 4000);
      try {
        const id = uploads.create(files);
        await conversation.fromOwner({ channel: 'page', text, telegram, worker, upload: id });
        return res.json({ messages: await messagesStore.recent(60), running: worker.workerStatus().running });
      } catch (err) {
        if (err instanceof uploads.UploadError) return res.status(400).json({ error: err.message });
        return sendFailure(res, err, { message: 'Failed to send the photos', ...LOG });
      }
    });
  });

  /** The owner's option on a question the assistant asked back (migration 0123). */
  router.post(`${BASE}/chat/:id/choose`, ...guard, async (req, res) => {
    const n = Number(req.body?.n);
    if (!/^\d{1,18}$/.test(req.params.id) || !Number.isInteger(n) || n < 0 || n > 4) {
      return res.status(400).json({ error: 'Unknown choice.' });
    }
    try {
      const out = await conversation.choose({ id: req.params.id, n, telegram, worker });
      return res.json({ ...out, messages: await messagesStore.recent(60), running: worker.workerStatus().running });
    } catch (err) {
      return sendFailure(res, err, { message: 'Failed to send the choice', ...LOG });
    }
  });

  router.post(`${BASE}/chat/:id/decide`, ...guard, async (req, res) => {
    if (!/^\d{1,18}$/.test(req.params.id)) return res.status(400).json({ error: 'Unknown message.' });
    try {
      const out = await conversation.decide({ id: req.params.id, approve: req.body?.approve === true, adminId: req.admin?.id ?? null, worker });
      return res.json({ ...out, messages: await messagesStore.recent(60), view: await view() });
    } catch (err) {
      return sendFailure(res, err, { message: 'Failed to apply the change', ...LOG });
    }
  });

  /** Stop using one lesson (the page's ✖ next to it; the same as /forget N). */
  router.delete(`${BASE}/lessons/:id`, ...guard, async (req, res) => {
    if (!/^\d{1,18}$/.test(req.params.id)) return res.status(400).json({ error: 'Unknown lesson.' });
    try {
      await learning.teach({ kind: 'forget', id: req.params.id }, { channel: 'page' });
      return res.json(await view());
    } catch (err) {
      return sendFailure(res, err, { message: 'Failed to remove the lesson', ...LOG });
    }
  });

  /** Read the owner's Telegram folders again (a one-shot login, or the running worker is asked). */
  // Migration 0128: a paid replay of past decisions (at most $3), run by the worker; a super admin only.
  router.post(`${BASE}/replay`, ...guard, async (req, res) => {
    try {
      return res.json(await replay.queue(req.body || {}, req.admin?.id ?? null));
    } catch (err) {
      if (err instanceof replay.ReplayError) return res.status(400).json({ error: err.message });
      return sendFailure(res, err, { message: 'Failed to queue the replay', ...LOG });
    }
  });

  router.get(`${BASE}/replay/:id`, ...guard, async (req, res) => {
    try {
      const row = await replay.view(req.params.id);
      return row ? res.json(row) : res.status(404).json({ error: 'No such replay.' });
    } catch (err) {
      if (err instanceof replay.ReplayError) return res.status(400).json({ error: err.message });
      return sendFailure(res, err, { message: 'Failed to read the replay', ...LOG });
    }
  });

  router.post(`${BASE}/refresh-telegram`, ...guard, async (req, res) => {
    try {
      const outcome = await worker.probeTelegram();
      if (outcome === 'no-credentials') return res.status(400).json({ error: 'Save the Telegram login first.' });
      return res.json({ outcome, ...(await view()) });
    } catch (err) {
      return sendFailure(res, err, { message: 'Failed to read the Telegram folders', ...LOG });
    }
  });

  /** Message the saved owner through the Wenze bot, to prove it can reach them. */
  router.post(`${BASE}/test-message`, ...guard, async (req, res) => {
    let settings;
    try {
      settings = await settingsStore.getSettings({ fresh: true });
    } catch (err) {
      return sendFailure(res, err, { message: 'Failed to read the Recruiter Assistant settings', ...LOG });
    }
    if (!settings.ownerTelegramId) return res.status(400).json({ error: 'Save the owner first.' });
    if (!telegram) return res.status(503).json({ error: 'The bot is not running.' });
    try {
      await telegram.sendMessage(settings.ownerTelegramId, TEST_TEXT);
    } catch (err) {
      return res.json({ ok: false, ...(await explainRefusal(err, telegram)) });
    }
    try {
      const saved = await settingsStore.markOwnerVerified(settings.ownerTelegramId);
      if (!saved) {
        return res.json({ ok: false, reason: 'changed', message: 'The owner was changed meanwhile. Send the test message again.' });
      }
      return res.json({ ok: true, ...(await view()) });
    } catch (err) {
      return sendFailure(res, err, { message: 'The message arrived, but it could not be recorded', ...LOG });
    }
  });

  return router;
}

module.exports = { createRecruiterAssistantSettingsRouter };
