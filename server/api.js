/**
 * HTTP API assembly.
 *
 * This file owns the Express app: global middleware (CORS, body parsers,
 * static admin build), auth middleware construction, and the mounting of every
 * feature route module in a stable, order-sensitive sequence. Route handlers
 * themselves live under server/routes/.
 *
 * Route modules receive their external collaborators (db, config, bot send
 * functions, AI services…) as injected dependencies from here. That keeps the
 * test suite's module-cache stubbing working: tests swap db/config/bot in
 * require.cache and re-require THIS file, which re-requires those modules and
 * hands the fresh (stubbed) references down to the cached route factories.
 */
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const config = require('../config/config');
const db = require('../database/db');
const { bot, sendQuestionToGroups, sendTestQuestion, sendBroadcastTest, sendBroadcastToGroups, sendConfirmationBroadcast, sendConfirmationBroadcastTest } = require('../bot/bot');
const { translateBatch } = require('../services/translationService');
const { processMessage: processScheduledMessage } = require('../services/schedulerService');
const { listBroadcastPlaceholders } = require('../services/broadcastTemplateService');
const {
  normalizeActiveFilter,
  resolveBroadcastTargetGroups,
} = require('../services/broadcastTargetService');

const {
  createAuthMiddleware,
  createInternalSharedSecretGuard,
  requirePermission,
} = require('./middleware/auth');

const { createFacebookLeadsRouter } = require('./routes/facebookLeadsRoutes');
const { createAuthRoutes } = require('./routes/authRoutes');
const { createHealthRoutes } = require('./routes/healthRoutes');
const { createSystemRoutes } = require('./routes/systemRoutes');
const { createRemoteRoutes } = require('./routes/remoteRoutes');
const { createErrorHandler } = require('./middleware/failureResponse');
const { createLeadsProxyRoutes } = require('./routes/leadsProxyRoutes');
const { createFacebookConnectRoutes } = require('./routes/facebookConnectRoutes');
const { createRingCentralConnectRoutes } = require('./routes/ringcentralConnect');
const { createHomeTimeViolationWebhookRoutes } = require('./routes/homeTimeViolationWebhookRoutes');
const { createMediaUploadRoutes } = require('./routes/mediaUploadRoutes');
const { createDriverGroupsRoutes } = require('./routes/driverGroupsRoutes');
const { createDriverProfilesRoutes } = require('./routes/driverProfilesRoutes');
const { createMileageBonusRoutes } = require('./routes/mileageBonusRoutes');
const { createQuestionsRoutes } = require('./routes/questionsRoutes');
const { createBroadcastRoutes } = require('./routes/broadcastRoutes');
const { createScheduledMessagesRoutes } = require('./routes/scheduledMessagesRoutes');
const { createLeadsRoutes } = require('./routes/leadsRoutes');
const { createMessageManagerRoutes } = require('./routes/messageManagerRoutes');
const { createEmployeeBirthdayRoutes } = require('./routes/employeeBirthdayRoutes');
const { createCompanyEmployeesRouter } = require('./routes/companyEmployeesRoutes');
const { createRecruiterAssistantInternalRouter } = require('./routes/recruiterAssistantInternalRoutes');

const adminBuildDir = path.join(__dirname, '..', 'admin', 'build');
const adminSpaIndexPath = path.join(adminBuildDir, 'index.html');

const app = express();

// ─── CORS ───
// In testing we default to permissive; production should set CORS_ALLOWED_ORIGINS
// to an explicit allow-list (comma-separated). Origin is honored via config.
const corsOptions = config.corsAllowAll
  ? { origin: true }
  : {
      origin(origin, cb) {
        // Non-browser requests (curl, server-to-server) have no Origin header.
        if (!origin) return cb(null, true);
        if (config.corsAllowedOrigins.includes(origin)) return cb(null, true);
        return cb(new Error(`Origin ${origin} not allowed by CORS policy`));
      },
    };
app.use(cors(corsOptions));
app.set('trust proxy', 1); // Render terminates TLS upstream; needed for rate-limit + IP logs.

// ─── Auth middleware (shared by every admin route module) ───
const authMiddleware = createAuthMiddleware(config, db);
const legacyAuthMiddleware = [authMiddleware, requirePermission('admin.full_access')];
const internalSharedSecretGuard = createInternalSharedSecretGuard(config);

// ─── Leads-Bot Proxy (MUST be before express.json()) ───
// The proxy preserves the raw body for Facebook's X-Hub-Signature-256
// verification.
app.use(createLeadsProxyRoutes());

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

// Serve admin panel static files (production build)
app.use('/admin', express.static(adminBuildDir));
// A build file that is not there is a 404, never the admin page. A page from an
// older build asks for scripts a deploy removed; answered with index.html (the
// `/admin/*` catch-all below), the browser refused it as a module and the race
// screen stayed blank, a kiosk with nobody to press F5 (November 2026).
app.get('/admin/assets/*', (req, res) => res.status(404).type('text/plain').send('Not found'));

// ─── FleetView removed ───
// The Fleet Operations Platform (/api/v1/* API + /update/* SPA + its background
// snapshot sync job) used to be mounted here. It is disabled and archived; see
// docs/ARCHIVED_FEATURES.md. Do not re-add a mount without reading that file.

// ─── Auth ───
app.use(createAuthRoutes({ db, config, authMiddleware }));
const { createAdminUserRoutes } = require('./routes/adminUserRoutes');
app.use(createAdminUserRoutes({ db, authMiddleware, requirePermission }));

// ─── Health checks, site root, presentation, Meta compliance pages ───
app.use(createHealthRoutes({
  db,
  config,
  // Injected rather than required inside the route: healthRoutes is the one
  // module that must stand up without a database behind it.
  countExhaustedInternalAlerts:
    require('../database/homeTimeInternalAlertOutbox').countExhaustedInternalAlerts,
  // The other home-time queue: the three manager notices.
  countFailedManagerNotices:
    require('../database/homeTime/notices').countFailedNotices,
  // The general operational outbox: every notice a Phase 5 feature sends.
  summariseOperationalNotifications:
    require('../database/operationalNotifications').summariseNotifications,
  // Counts only: open findings, the last background correction pass, identity
  // coverage, home-stay integrity, model-listing freshness.
  getOperationsHealth: require('../services/operations/healthSummary').getOperationsHealth,
  // While economy mode is on the operations block is not built at all — it is
  // the most expensive read in the application. The container's HEALTHCHECK
  // asks every 30 seconds; the block is cached for 15 minutes, so it is built
  // up to ~96 times a day (services/operations/economy.js).
  getEconomyState: require('../services/operations/economy').currentEconomy,
}));
app.use(createSystemRoutes({ authMiddleware }));

// ─── Presenter remote (/remote) ───
// Public by design and mounted here, ahead of every authenticated router and
// ahead of the admin SPA catch-all: the phone that opens it is holding a QR
// code from a projector, not an admin session. It serves one self-contained
// file and talks to nothing on this server — see server/routes/remoteRoutes.js.
app.use(createRemoteRoutes());

// ─── Facebook internal endpoints + connect/OAuth flow ───
app.use(createFacebookConnectRoutes({ db, internalSharedSecretGuard }));

// ─── Recruiter Assistant worker → hub (loopback + the running worker's token) ───
// docs/architecture/recruiter-assistant.md; anything else gets a 404.
app.use('/api/internal/recruiter-assistant', createRecruiterAssistantInternalRouter({ telegram: bot.telegram }));

// ─── Recruiter self-serve RingCentral login (public: the link is the credential) ───
app.use(createRingCentralConnectRoutes());

// ─── Bitrix robot → home-time violation alerts (public, behind a shared secret) ───
// The secret rides in the query string (a Bitrix robot can set no header); the
// route never throws to the error handler below, which logs the URL.
app.use('/api/integrations', createHomeTimeViolationWebhookRoutes({ telegram: bot.telegram }));

// ─── Media Upload ───
// `stagingTelegram` is exposed so tests can stub its `callApi` to drive the
// upload route without touching the network (re-exported below).
const { router: mediaUploadRouter, stagingTelegram } = createMediaUploadRoutes({ config, authMiddleware: legacyAuthMiddleware });
app.use(mediaUploadRouter);

// ─── Feature routers on dedicated path prefixes ───

// `/api/dispatch/*` is gone: the dispatcher ETA testing panel's endpoints went
// with the ETA feature (October 2026, docs/architecture/retired-dispatch-eta.md).
app.use('/api/facebook-leads', createFacebookLeadsRouter({ authMiddleware: legacyAuthMiddleware }));

// ─── Driver Home-Time Tracking ───
const { createHomeTimeRouter } = require('./routes/homeTimeRoutes');
app.use('/api/home-time', createHomeTimeRouter({ authMiddleware: legacyAuthMiddleware, telegram: bot.telegram }));

const { createLiveLocationsRouter } = require('./routes/liveLocationsRoutes');
app.use('/api/live-locations', createLiveLocationsRouter({ authMiddleware: legacyAuthMiddleware }));

// Needs Attention. Two gates on purpose: reading a finding is ordinary
// administration, while APPLYING a correction changes a driver's record, so the
// write routes require `operations.corrections.apply` INSTEAD of the blanket
// gate — an OR against `admin.full_access` would separate nothing. Migration
// 0018 adds the permission and grants it to super_admin.
const { createOperationsRouter } = require('./routes/operationsRoutes');
app.use('/api/operations', createOperationsRouter({
  authMiddleware: legacyAuthMiddleware,
  applyMiddleware: [authMiddleware, requirePermission('operations.corrections.apply')],
}));

// Monitoring → Logs: who changed what in Bitrix, and why. Super
// administrators only, by ROLE (requireSuperAdmin inside the router).
const { createActivityLogRouter } = require('./routes/activityLogRoutes');
app.use('/api/activity-log', createActivityLogRouter({ authMiddleware }));

const { createBotUsersRouter } = require('./routes/botUsersRoutes');
app.use('/api/bot-users', createBotUsersRouter({ authMiddleware: legacyAuthMiddleware }));

const { createAutoReactionsRouter } = require('./routes/autoReactionsRoutes');
app.use('/api/auto-reactions', createAutoReactionsRouter({ authMiddleware: legacyAuthMiddleware }));

const { createSettingsRouter } = require('./routes/settingsRoutes');
app.use('/api/settings', createSettingsRouter({ authMiddleware: legacyAuthMiddleware, telegram: bot.telegram }));

const { createRecruiterRouter } = require('./routes/recruiterRoutes');
app.use('/api/recruiters', createRecruiterRouter({ authMiddleware: legacyAuthMiddleware }));

// Public, like the recruiters' leaderboard: the Gross Grand Prix displays at
// /dispatch and /dispatchteam. Datatruck is read by the server, never the page.
// Only replacing the 4 PM video (PUT /api/gross-race/video) needs a sign-in.
const { createGrossRaceRoutes } = require('./routes/grossRaceRoutes');
const { createGrossRaceFeed } = require('../services/grossRace/feed');
const { createRacePageVersion } = require('../services/grossRace/pageVersion');
app.use(createGrossRaceRoutes({
  feed: createGrossRaceFeed(),
  racePageVersion: createRacePageVersion({ assetsDir: path.join(adminBuildDir, 'assets') }),
  authMiddleware: legacyAuthMiddleware, // replacing the celebration video only
}));
// Samsara safety events on those screens: NOT public. Only a screen opened with
// the secret link, or a signed-in full admin (the example page, the settings).
// docs/architecture/gross-race-safety-events.md.
const { createGrossRaceSafetyRoutes } = require('./routes/grossRaceSafetyRoutes');
const { createSafetyFeed } = require('../services/grossRace/safetyFeed');
app.use(createGrossRaceSafetyRoutes({ feed: createSafetyFeed(), authMiddleware: legacyAuthMiddleware }));

// Teaching Wenze what it may tell a candidate. Mounted beside the recruiters
// rather than under settings: it is operational content a recruiting manager
// maintains, not a connection setting.
const { createRecruitingKnowledgeRouter } = require('./routes/recruitingKnowledgeRoutes');
app.use('/api', createRecruitingKnowledgeRouter({ authMiddleware: legacyAuthMiddleware }));

const { createBotMessagesRouter } = require('./routes/botMessagesRoutes');
app.use('/api/bot-messages', createBotMessagesRouter({ authMiddleware: legacyAuthMiddleware, telegram: bot.telegram }));

// GET /api/groups/:groupId/members — users the bot has seen in a group, for
// the Driver Groups "Driver Username" dropdown. Only defines /:groupId/members,
// so the driver-group routes mounted after still match everything else.
const { createGroupMembersRouter } = require('./routes/groupMembersRoutes');
app.use('/api/groups', createGroupMembersRouter({ authMiddleware: legacyAuthMiddleware }));

// ─── Feature route modules (full paths, mounted at the app root) ───
app.use(createDriverGroupsRoutes({ db, authMiddleware: legacyAuthMiddleware }));
app.use(createDriverProfilesRoutes({ db, authMiddleware: legacyAuthMiddleware }));
app.use(createMileageBonusRoutes({ authMiddleware: legacyAuthMiddleware }));
app.use(createQuestionsRoutes({
  db,
  authMiddleware: legacyAuthMiddleware,
  sendQuestionToGroups,
  sendTestQuestion,
  translateBatch,
}));
app.use(createBroadcastRoutes({
  db,
  authMiddleware: legacyAuthMiddleware,
  sendBroadcastToGroups,
  sendBroadcastTest,
  sendConfirmationBroadcast,
  sendConfirmationBroadcastTest,
  resolveBroadcastTargetGroups,
  normalizeActiveFilter,
  listBroadcastPlaceholders,
}));
app.use(createScheduledMessagesRoutes({
  db,
  authMiddleware: legacyAuthMiddleware,
  processScheduledMessage,
  normalizeActiveFilter,
}));
app.use(createLeadsRoutes({ db, authMiddleware: legacyAuthMiddleware }));
app.use(createMessageManagerRoutes({ authMiddleware: legacyAuthMiddleware, bot }));
app.use(createEmployeeBirthdayRoutes({ db, config, authMiddleware: legacyAuthMiddleware, bot }));
app.use('/api/company-employees', createCompanyEmployeesRouter({ authMiddleware: legacyAuthMiddleware }));

// The example of a Samsara event on the race screens (the owner, 9 December
// 2026): the one page under `/dispatch/` that is not the retired Dispatch
// Center, so it is served BEFORE `/dispatch/*` meets its 410 below. Public,
// like the newest event it plays (the owner, 11 December 2026: the link is
// sent to anyone to show what the screens will do).
app.get('/dispatch/examplesam', (req, res) => sendAdminSpa(res));

// ─── Removed features: their old page URLs answer 410 Gone ───
// Mounted immediately before the SPA catch-all so a surviving route always
// wins, and so /trailers, /questions, /answers and /qbq stop resolving to the
// admin shell for sections that no longer exist.
const { createRetiredRoutes } = require('./routes/retiredRoutes');
app.use(createRetiredRoutes());

// ─── Catch-all for the admin SPA ────────────────────────────────────────────
//
// `/dispatch` and `/dispatchteam` are the Gross Grand Prix race displays, public
// pages of the SPA like `/recruiters`. `/dispatch` used to be the Dispatch
// Center, which stays retired: `/dispatch/*` still answers 410 from
// `retiredRoutes`, mounted BEFORE this so a held deep link never reaches the
// shell.
// Asset URLs are absolute (/admin/assets/… via Vite's `base`), so the same
// index.html works under either prefix.
function sendAdminSpa(res) {
  if (!fs.existsSync(adminSpaIndexPath)) {
    return res.status(503).type('text/plain').send(
      'Admin UI build is missing (admin/build/index.html). '
      + 'From repo root run: cd admin && npm install && npm run build. '
      + 'In production the Dockerfile builds it (npm run build --prefix admin).',
    );
  }
  return res.sendFile(adminSpaIndexPath);
}
app.get(['/admin', '/admin/*', '/recruiters', '/recruiters/*', '/dispatch', '/dispatchteam'], (req, res) => sendAdminSpa(res));

// ─── Terminal error handler ───
// MUST be last: Express only reaches an error handler mounted after every route.
// Without one, an error escaping a handler produced Express's default HTML
// stack page, and the admin panel's fetch layer — seeing HTML where JSON
// belonged — reported "this tab is running an outdated version" for what was
// actually a server fault. This answers JSON with a classified code instead
// (503 + DB_UNAVAILABLE / DB_QUOTA for a database problem, 500 otherwise).
app.use(createErrorHandler());

// ─── Start server function ───
let httpServer = null;

function startServer() {
  httpServer = app.listen(config.port, () => {
    console.log(`[API] Server running on port ${config.port}`);
  });
}

function stopServer() {
  if (!httpServer) return Promise.resolve();
  return new Promise((resolve, reject) => {
    httpServer.close((err) => {
      if (err) {
        reject(err);
        return;
      }
      httpServer = null;
      console.log('[API] HTTP server closed.');
      resolve();
    });
  });
}

// `stagingTelegram` is exported so tests can stub its `callApi` to drive the
// upload route without touching the network.
module.exports = { app, startServer, stopServer, stagingTelegram };
