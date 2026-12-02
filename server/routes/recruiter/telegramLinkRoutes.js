'use strict';

/**
 * Linking a recruiter to a Telegram account, from the admin panel, so the leads
 * bot also writes to them privately (owner, 2 December 2026).
 *
 *   GET /leads-bot-starts  → the people who pressed Start in the leads bot:
 *                            names, username, Telegram id, and whom each is
 *                            already linked to. Nothing else about them.
 *   PUT /:id/telegram      → { telegramUserId } links, { telegramUserId: null }
 *                            unlinks. Only someone who pressed Start can be
 *                            linked, and one account is one recruiter.
 *
 * Admin-guarded like every other recruiter route. The rules live in
 * services/facebookLeads/recruiterTelegramLink.js.
 *
 * Registered by ../recruiterRoutes.js.
 */
const { linkRecruiterTelegram, listStarts } = require('../../../services/facebookLeads/recruiterTelegramLink');

function registerRecruiterTelegramRoutes(router, { authMiddleware }) {
  router.get('/leads-bot-starts', authMiddleware, async (req, res) => {
    try {
      res.json({ starts: await listStarts() });
    } catch (err) {
      console.error('[RECRUITER API] leads bot starts failed:', err.message);
      res.status(500).json({ error: 'Failed to load who pressed Start in the leads bot' });
    }
  });

  router.put('/:id/telegram', authMiddleware, async (req, res) => {
    try {
      const { recruiter, notified } = await linkRecruiterTelegram(req.params.id, req.body?.telegramUserId ?? null);
      res.json({
        ok: true,
        notified,
        telegramUserId: recruiter.telegram_user_id != null ? String(recruiter.telegram_user_id) : null,
      });
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) console.error('[RECRUITER API] telegram link failed:', err.message);
      res.status(status).json({ error: status >= 500 ? 'Failed to save the Telegram link' : err.message });
    }
  });
}

module.exports = { registerRecruiterTelegramRoutes };
