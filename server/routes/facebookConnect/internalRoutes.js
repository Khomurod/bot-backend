/**
 * Internal server-to-server endpoints called by the Python leads engine
 * (leads-bot/): webhook ingest, /connect command setup, SMS mirror
 * registration, the Telegram SMS reply relay (in the group, or in a
 * recruiter's private chat), /start in a private chat, and the recruiter
 * extension list the inbound-SMS subscription is built from.
 *
 * Every route is behind internalSharedSecretGuard — these are NOT public. They
 * keep their full paths (/api/internal/facebook/*) because the Python side
 * calls them by absolute URL.
 *
 * Split out of server/routes/facebookConnectRoutes.js.
 */
const express = require('express');
const { createConnectSession } = require('../../../services/facebookConnectService');
const { getLeadsTelegram, sendLeadsMessage } = require('../../../services/leadsTelegramClient');
const {
  handleTelegramSmsReply,
  registerSmsMirror,
} = require('../../../services/facebookLeadSmsMirrorService');
const { enqueueVerifiedFacebookPayload } = require('../../../services/facebookWebhookService');
const { recordStart } = require('../../../services/facebookLeads/recruiterTelegramLink');
const rc = require('../../../database/ringcentral');

function createFacebookInternalRoutes({ db, internalSharedSecretGuard }) {
  const router = express.Router();

  router.post('/api/internal/facebook/webhook-events', internalSharedSecretGuard, async (req, res) => {
    try {
      const result = await enqueueVerifiedFacebookPayload(req.body || {});
      res.json({ status: 'accepted', ...result });
    } catch (err) {
      console.error('[API] Facebook internal webhook ingest failed:', err.message);
      res.status(500).json({ error: 'Failed to ingest Facebook webhook payload', detail: err.message });
    }
  });

  router.post('/api/internal/facebook/connect-command', internalSharedSecretGuard, async (req, res) => {
    try {
      const telegramGroupId = Number(req.body?.telegramGroupId);
      const groupName = typeof req.body?.groupName === 'string' ? req.body.groupName : 'Unknown';
      if (!Number.isFinite(telegramGroupId)) {
        return res.status(400).json({ error: 'telegramGroupId is required' });
      }

      const { connectUrl, session } = await createConnectSession({
        telegramGroupId,
        groupName,
        requestedBy: {
          id: req.body?.requestedBy?.id || null,
          name: req.body?.requestedBy?.name || 'Unknown',
        },
      });

      const existingConnections = await db.getFacebookPageConnectionsByTelegramGroupId(telegramGroupId);
      return res.json({
        status: 'ok',
        connectUrl,
        sessionToken: session.session_token,
        existingPages: existingConnections.map((page) => ({
          pageId: page.page_id,
          pageName: page.page_name,
          isActive: page.is_active,
        })),
      });
    } catch (err) {
      console.error('[API] Facebook connect command setup failed:', err.message);
      return res.status(500).json({ error: 'Could not create Facebook connect session', detail: err.message });
    }
  });

  router.post('/api/internal/facebook/register-sms-mirror', internalSharedSecretGuard, async (req, res) => {
    try {
      const telegramChatId = req.body?.telegramChatId;
      const telegramMessageId = Number(req.body?.telegramMessageId);
      const driverPhone = req.body?.driverPhone;
      const smsBody = req.body?.smsBody;
      const sourceType = req.body?.sourceType || 'outbound_auto';

      if (telegramChatId == null || telegramChatId === '') {
        return res.status(400).json({ error: 'telegramChatId is required' });
      }
      if (!Number.isFinite(telegramMessageId)) {
        return res.status(400).json({ error: 'telegramMessageId is required' });
      }

      const result = await registerSmsMirror({
        telegramChatId,
        telegramMessageId,
        driverPhone,
        smsBody,
        sourceType,
        // Which of OUR numbers the driver reached. That number decides who
        // replies from Telegram, so an inbound SMS to a recruiter's line keeps
        // the conversation on that line.
        toNumber: req.body?.toNumber,
        recruiterId: req.body?.recruiterId,
      });
      return res.json({ status: 'ok', ...result });
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) {
        console.error('[API] Facebook register-sms-mirror failed:', err.message);
      }
      return res.status(status).json({
        error: err.message || 'Failed to register SMS mirror',
      });
    }
  });

  /**
   * The RingCentral extensions inbound SMS must be watched on.
   *
   * The Python leads engine registers ONE subscription with one
   * `message-store/instant?type=SMS` filter per extension, so a driver texting
   * any recruiter's number still lands in the Telegram hub. It needs the
   * extension ids to build those filters, and only this app knows them.
   *
   * Ids only — no numbers, no names, no credentials. And only id, name and
   * extension are READ: this runs every 15 minutes, and the whole row carries
   * every encrypted token.
   */
  router.get('/api/internal/ringcentral/sms-extensions', internalSharedSecretGuard, async (req, res) => {
    try {
      const recruiters = await rc.listRecruiterSmsExtensions();
      const extensions = recruiters
        .map((recruiter) => recruiter.rc_extension_id)
        .filter(Boolean)
        .map(String);

      // A NULL cannot become an event filter, so dropping it is right — but
      // dropping it SILENTLY is what hid the bug: a recruiter with a pasted JWT
      // texted leads from their own number while nothing watched it for a
      // reply. ringCentralTokenRefreshService backfills the identity (at boot
      // and daily); this line is how you see that it has not yet.
      const missing = recruiters.filter((recruiter) => !recruiter.rc_extension_id);
      if (missing.length) {
        console.warn(
          `[API] ${missing.length} recruiter(s) with working RingCentral credentials have no `
          + 'extension recorded, so inbound SMS to their numbers is not watched: '
          + `${missing.map((r) => r.name || `#${r.id}`).join(', ')}`
        );
      }
      return res.json({ extensions: [...new Set(extensions)] });
    } catch (err) {
      console.error('[API] RingCentral sms-extensions failed:', err.message);
      return res.status(500).json({ error: 'Failed to list RingCentral extensions' });
    }
  });

  router.post('/api/internal/facebook/telegram-sms-reply', internalSharedSecretGuard, async (req, res) => {
    try {
      const telegramChatId = req.body?.telegramChatId;
      const replyToMessageId = Number(req.body?.replyToMessageId);
      const replyText = req.body?.replyText;
      const userReplyMessageId = req.body?.userReplyMessageId != null
        ? Number(req.body.userReplyMessageId)
        : null;

      if (telegramChatId == null || telegramChatId === '') {
        return res.status(400).json({ error: 'telegramChatId is required' });
      }
      if (!Number.isFinite(replyToMessageId)) {
        return res.status(400).json({ error: 'replyToMessageId is required' });
      }

      const telegram = getLeadsTelegram();
      const result = await handleTelegramSmsReply(telegram, {
        telegramChatId,
        replyToMessageId,
        replyText,
        userReplyMessageId: Number.isFinite(userReplyMessageId) ? userReplyMessageId : null,
        // Who typed it, for the copy in the recruiter's private chat.
        fromName: typeof req.body?.fromName === 'string' ? req.body.fromName.slice(0, 100) : null,
      });
      return res.json({ status: 'ok', ...result });
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) {
        console.error('[API] Facebook telegram-sms-reply failed:', err.message);
      }
      return res.status(status).json({
        error: err.message || 'Failed to send SMS reply',
        detail: err.smsResult?.detail || null,
      });
    }
  });

  /**
   * /start in a private chat with the leads bot: remember the person so an
   * administrator can link them to a recruiter, and hand back what the bot
   * should answer. Names and the Telegram id only.
   */
  router.post('/api/internal/leads-bot/start', internalSharedSecretGuard, async (req, res) => {
    try {
      const result = await recordStart({
        telegramUserId: req.body?.telegramUserId,
        firstName: typeof req.body?.firstName === 'string' ? req.body.firstName.slice(0, 100) : null,
        lastName: typeof req.body?.lastName === 'string' ? req.body.lastName.slice(0, 100) : null,
        username: typeof req.body?.username === 'string' ? req.body.username.slice(0, 64) : null,
      });
      return res.json({ status: 'ok', ...result });
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) console.error('[API] Leads bot /start failed:', err.message);
      return res.status(status).json({ error: err.message || 'Failed to record /start' });
    }
  });

  return router;
}

module.exports = { createFacebookInternalRoutes };
