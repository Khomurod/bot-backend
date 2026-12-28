# Module Map — `bot-backend` (Wenze Investments Operations Hub)

> **Purpose of this document.** This app has grown into one large, working
> production system. This map does **not** change any code. It records *where
> each feature already lives today* and proposes a **logical module structure**
> so future changes are easier to reason about and safer to make.
>
> **Read this first if you are about to change the app.** Find the feature you
> are touching, see which files it owns, read the "Risks" and "Do NOT touch yet"
> notes, and follow `docs/deployment/pre-deploy-checklist.md` before shipping.

## Guiding principles (do not violate)

1. **Reliability over novelty.** The best change is the smallest safe one.
2. **Structured API data first**, AI/OCR fallback second.
3. **Untrusted driver and candidate text stays data** when it reaches a model:
   each consumer that sends it keeps its own handling (for example
   `sanitizeForPrompt` in `services/aiAnnotationService.js`, the Safety
   Approvals and hiring-stage readers, the after-hours composer).
4. **Idempotency is preserved** for every external send (Telegram, RingCentral,
   Bitrix24, Meta webhook, Datatruck). See the idempotency ledgers below.
5. **Retries stay safe**, with exponential backoff where already used.
6. This is a **modular monolith**, not microservices. One repo, one main
   deployment, plus three already-justified separate processes:
   - the **Python leads-bot** child process (`leads-bot/`),
   - the **Python Recruiter Assistant** child process (`recruiter-assistant/`,
     the owner's own Telegram account; isolated on the owner's request and
     because a user-account connection must never share the hub's
     environment), and
   - the **Samsara safety poller** in its own repo
     (`github.com/Khomurod/samsara-integration`), split out because its
     polling caused memory pressure / OOM in the main process.

## High-level runtime shape

```
index.js  ── orchestrates everything ──────────────────────────────┐
  ├── bot/            Telegraf bot (BOT_TOKEN, "Wenze Feedback")     │
  ├── server/         Express API + serves the React admin panel     │
  ├── services/       ~75 long-running services & feature logic       │
  ├── database/       Postgres pool + per-feature query helpers       │
  ├── admin/          React + Vite admin panel (built to admin/build) │
  ├── config/         config.js, tokens, Bitrix field maps            │
  ├── leads-bot/      Python FastAPI child process (Meta/RingCentral) │  spawned + supervised
  └── recruiter-assistant/  Python child (owner's Telegram account)  │  spawned only when switched on
                                                                      │  (restart backoff + circuit breaker)
Separate repo: samsara-integration ── shares Postgres `groups` table ─┘  + shared Telegram tokens
```

`index.js` responsibilities: validate distinct Telegram polling tokens, run
`db.initializeDatabase()`, wire Telegram instances into the location /
Facebook services, start the Express server + Telegraf bot + ~13 background
services, spawn and supervise the Python leads-bot (exponential-backoff restart
+ circuit breaker; exit code 78 = permanent config error), ask the Recruiter
Assistant's supervisor to match its settings, and perform graceful shutdown
(stop services → SIGTERM/SIGKILL the children → drain the DB pool).

---

## Proposed logical modules → current files

The tables below map the **8 target modules** to the files that already
implement them. **Nothing has been moved.** These are logical owners, not new
folders. Treat this as the target structure that documentation-first
organization should converge toward.

### 1. Safety Module (mostly external)

| Concern | Current location |
|---|---|
| Samsara safety events, alerts, videos, safety captions, safety idempotency, missing-video recovery | **External repo** `samsara-integration` (own Render service, free plan: it sleeps without an external ping to its `/health`). See its `docs/architecture/module-map.md`. |
| **Its settings**, and the schema for them | **Here.** `database/samsaraSettings.js`, `server/routes/settings/samsaraRoutes.js`, `admin/src/pages/settings/SamsaraTab.jsx`, migration 0013 |
| The recovery queue, read-only for diagnostics | `database/samsaraVideoRecovery.js` (never writes — the poller owns the jobs) |
| The per-driver switch for alerts in the driver's own group (written here, read and enforced by the poller) | `database/samsaraDriverGroupAlerts.js`, `PUT /api/groups/:groupId/samsara-driver-alerts` (`server/routes/driverGroupsRoutes.js`), `admin/src/pages/groups/SamsaraAlertsSwitch.jsx` + `samsaraSwitchText.js`, migration 0090; "is it applied" from the poller's heartbeat (`getSamsaraSwitchEnforcement`) — `samsara-driver-group-alerts.md` |
| The envelope both services open the Samsara API key with | `lib/security/sharedIntegrationCrypto.js` (mirrored in the other repo) |
| Separation rationale | `samsara-separation.md`, the note in `index.js` where the poller used to be spawned |
| Settings + recovery contract | `samsara-settings-and-video-recovery.md` |

> **Do NOT re-add** the Samsara safety poller to this repo. It was removed on
> purpose to stop OOM kills. The two services cooperate only through the shared
> database and shared Telegram tokens — no in-process link, and **no HTTP link
> either**: `samsara_settings` is the configuration channel, and adding a second
> one is how the panel and the poller end up disagreeing.

### 2. Dispatch Module

| Concern | Current files |
|---|---|
| **Home-time violation alerts** — since 11 November 2026 decided by Wenze (before that Bitrix pipeline 33) → accounting | Wenze's verdict: `lib/homeTime/ownViolations.js`, `lib/homeTime/cardMatch.js` (pure), `services/homeTime/ownViolations.js` (the pass, the card move), `database/homeTime/violationCycles.js`, drivers' own rules `database/homeTime/policyExceptions.js` + `services/homeTime/policyExceptionsAdmin.js` + `server/routes/homeTime/policyExceptionRoutes.js` + `admin/src/pages/homeTime/DriverRulesCard.jsx` (migration 0103); shared posting `services/homeTime/violationPosting.js`; pure: `lib/homeTime/violations.js`; data: `database/homeTime/violationNotices.js` (migration 0079) + the three `violation_alerts_*` columns on `home_time_settings`; the pass and the webhook's work: `services/homeTime/violationAlerts.js` (reads Bitrix through `services/bitrix24DealStages.js` `callBitrix`); the webhook: `server/routes/homeTimeViolationWebhookRoutes.js`; the buttons and the reason: `bot/handlers/homeTimeViolationHandlers.js`; settings: `server/routes/homeTime/settingsRoutes.js`, `admin/src/pages/homeTime/ViolationAlertsCard.jsx`; the webhook secret (created in the app, stored encrypted, migration 0080): `services/homeTime/violationWebhookSecret.js`, `admin/src/pages/homeTime/ViolationWebhookLink.jsx` |
| **Telegram identity** — which account is which human | the rule: `lib/identity/telegramResolution.js`; the table: `database/driverPeople/telegramIdentities.js` (migration 0049); the check: `services/operations/checks/telegramIdentity.js`; the write: `services/operations/corrections/telegramActions.js` (the matched candidate, or the one a person confirmed); the name comparison: `lib/drivers/nameTolerance.js` |
| Unit-number & driver-name parsing from group titles | `lib/drivers/driverGroupTitle.js` (central parser, reused widely) |
| **The Dispatcher Board** — read only for Home Time's home-in / home-out | pure: `lib/board/{parse,truck,rowKey,statusSemantics}.js`, `lib/drivers/fleetType.js`, `lib/drivers/truckIdentity.js` (a truck = fleet, number, owner; the truck's fleet beside the driver's type), `lib/identity/boardResolution.js` (which person a row names); the board's truck onto the profile: `services/operations/checks/truckFromBoard.js` + `corrections/truckFromBoardActions.js`; settings: `database/dispatchBoardSettings.js`, `server/routes/settings/dispatchBoardRoutes.js`, `admin/src/pages/settings/DispatcherBoardTab.jsx` + `settings/dispatcherBoard/FeedCard.jsx` (the ETA card that sat beside it went with the ETA feature, October 2026); transport: `services/dispatchBoard/client.js`; the snapshot and its ONE writer: `database/dispatchBoard.js`, `services/dispatchBoard/poller.js`; rows to people at read time: `services/dispatchBoard/rowPeople.js`; its readers: `lib/homeTime/boardPresence.js` + `services/homeTime/boardPresenceWatch.js` (Home Time), and the Board ↔ Bitrix check (row below); the Board ↔ Wenze ↔ Datatruck comparison (read-only, on request): `lib/fleetCrossCheck/compare.js`, `services/fleetCrossCheck/report.js` + `datatruckRead.js`, `server/routes/settings/fleetCrossCheckRoutes.js`, `settings/dispatcherBoard/FleetCrossCheckCard.jsx`; the same comparison as a daily check in the sweep: `services/fleetCrossCheck/daily.js` (the day's Datatruck read, in memory), `lib/fleetCrossCheck/findings.js`, `services/operations/checks/fleetCrossCheck.js`, `corrections/driverTypeActions.js` (`fleet.set_driver_type`, approval only). The board checks, person-link correction and board-vs-Home-Time contradictions were removed in October 2026 (keys in `services/operations/checks/retired.js`; `docs/architecture/dispatcher-board.md`) |
| **The control channel** — answering Wenze in Telegram | pure: `lib/control/{intent,askable,questionWording,fingerprint,buttons}.js`; data: `database/{controlSettings,controlOperators,controlReplies,controlKnowledge}.js` + the question columns and health counts in `database/operationalNotifications.js` → `operationalNotificationHealth.js`; asking: `services/control/askPass.js` (on the consistency timer); the morning summary: `services/control/dailyDigest.js` → `lib/control/digest.js` + `database/controlDigest.js`; answering: `bot/controlReplyHandlers.js` → `services/control/replyHandler.js` (a typed reply) or `services/control/buttonHandler.js` (a tap on a question's buttons) → `services/control/answerQuestion.js` (shared) → `services/control/actions.js` (the ONLY writer; a choice question's Working / Not working goes to `services/operations/corrections/statusActions.js`); reading a reply the rules could not: `services/control/aiIntent.js` (the one AI seam, reached only on `unclear`); remembering: `services/control/memory.js`; admin: `server/routes/settings/controlRoutes.js`, `admin/src/pages/settings/control/{ControlChannelCard,RememberedAnswers}.jsx` |
| **The Groups page** — five views over one list | the classifier: `admin/src/pages/groups/driverProfileShaping.js groupView`; the page: `admin/src/pages/GroupsPage.jsx` + `groups/*`; the open questions beside each row: `database/driverGroupDirectory.js`; retyping a chat: `services/operations/corrections/groupActions.js` (ends the person layer's placeholder named after the chat itself) |
| Truck GPS fallback chain (Samsara → Factor ELD → Leader ELD) | `services/liveLocationResolver.js` (orchestrator, `withTransientRetries`) |
| Samsara GPS lookup | `services/samsaraLocationService.js` |
| Factor / Leader ELD (Drive HoS platform) | `services/driveHosEldService.js` |
| ETA / routing (Live Locations) | `services/etaRoutingService.js` |
| Datatruck active-load lookups | `services/datatruckLoadService.js`, `services/datatruckApiService.js`, `services/loadWindowParse.js` |
| Geocoding | `services/geocoder.js` |
| Dispatch Telegram command `/location` | `bot/handlers/dispatchCommandHandlers.js` (over `services/liveLocationResolver.js`) |
| Gross Grand Prix displays (`/dispatch`, `/dispatchteam`) | pure: `services/grossRace/{week,standings}.js`; the held week and the Datatruck reads: `services/grossRace/feed.js` (`fetchOrdersByPickupDate` in `services/datatruckApiService.js`); `server/routes/grossRaceRoutes.js` (public `GET /api/gross-race`, the birthday card); today's birthdays: `services/grossRace/birthdays.js` (the one holder, fed by `services/birthdayService.js` and `services/employeeBirthdayWishService.js`), `birthdayRestore.js` + `database/raceBirthdays.js` (after a restart); `admin/src/pages/grossRace/`. `docs/architecture/gross-race.md`. Samsara events on the screens: `services/grossRace/{safetyLabels,screenKey,safetyClips,safetyFeed}.js`, `database/grossRaceSafety.js`, `server/routes/grossRaceSafetyRoutes.js`, `admin/src/pages/grossRace/safety/`, `admin/src/pages/settings/grossRace/SafetyScreensCard.jsx`, Communications → Display `admin/src/pages/DisplayPage.jsx` (`docs/architecture/gross-race-safety-events.md`) |
| **Retired** | The Dispatch Center at `/dispatch` — Send Load, its rate-confirmation parser, and the per-group diagnostics expander. `docs/architecture/retired-dispatch-center.md` |
| **Retired** | The dispatcher ETA updates, `/update`, `/status`, `/load`, the pinned-load reading and the stored recent loads (October 2026). `docs/architecture/retired-dispatch-eta.md` |
| **Retired** | The Datatruck peer reactions: 👍/🔥 and a model-written joke on `@datatruck_driver_bot`'s posts in driver groups (November 2026). `docs/ARCHIVED_FEATURES.md` |

### 3. Recruiting / Lead Pipeline Module

| Concern | Current files |
|---|---|
| Meta/Facebook webhook front door (signature check, then the whole payload — leads and Messenger — handed to the Node queue); RingCentral inbound SMS webhook | **Python** `leads-bot/webhook_server.py`, `sms.py` (access token, inbound attachments), `rc_inbound_subscription.py`, `config.py`, `main.py` (child process, `ENABLE_LEADS_BOT`) |
| Node raw-webhook proxy (preserves `X-Hub-Signature-256`) | `server/api.js` (`proxyToLeadsBot`, mounted before `express.json`) |
| Verified-payload queue + retry; **lead idempotency** (`facebook_webhook_events`, key `leadgen:<pageId>:<leadgen_id>`) | `services/facebookWebhookService.js` |
| Auto-SMS templates + two-way RingCentral reply mirroring | `services/facebookLeadAutoMessageService.js`, `facebookLeadSmsTemplate.js`, `facebookLeadSmsMirrorService.js`, `ringCentralSmsService.js` |
| One lead event: post → CRM → record → text | `services/facebookLeadEventProcessor.js` (the queue that runs it stays in `facebookWebhookService.js`) |
| The leads bot in a recruiter's private chat: copies on their number, private replies, `/start` and linking | `services/facebookLeads/{recruiterDm,recruiterTelegramLink}.js`, `lib/recruiting/privateChatText.js`, `database/facebookLeads/recruiterDm.js` (migration 0114), `server/routes/recruiter/telegramLinkRoutes.js`, `leads-bot/webhook/private_chat.py`, `admin/src/pages/settings/ringcentral/RecruiterTelegram.jsx`. `docs/architecture/leads-bot-private-chat.md` |
| Recruiter Assistant: the owner's own Telegram account with third-party recruiters (Shadow drafts; "Ask me first" sends on the owner's ✅) | **Python** `recruiter-assistant/` (Telethon reader, Claude, pre-filter, guards, schedule, pricing, `outbox.py` + `sender.py` (the only writer), `login.py`); `services/recruiterAssistant/{worker,events,ownerControl,approvals,conversation,learning}.js`, `database/recruiterAssistant/{approvals,messages,learning}.js` (migrations 0116, 0118, 0120), `lib/recruiterAssistant/{proposals,telegramInfo,learn}.js`, `recruiter-assistant/commands.py` (the owner's chat), `recruiter-assistant/{learner,examples}.py` (learning from the owner's past answers), `recruiter-assistant/{group_scan,recipients}.py` (a group's pass; who an action may write to), `recruiter-assistant/{asking,cascade}.py` (which model answers; migration 0122), `recruiter-assistant/{tasks,hiring}.py` (the owner's HIRING command; migration 0123), `recruiter-assistant/{catchup,phones}.py` + `database/recruiterAssistant/openedChats.js` (chats it opened, first-sight catch-up, phones into HIRING cards; migration 0124), `recruiter-assistant/{scanning,courtesy,replay,hiring_context,chat_vision,chat_finish,hiring_post,presend,privacy,protected,ambiguity,safety_relay,relay_source,weekly,live_replay,lookup,owner_acts,photo_post}.py` (the decision path: `docs/architecture/recruiter-assistant-chat.md`; trust, relay, learning: `docs/architecture/recruiter-assistant-trust.md`) + `lib/recruiterAssistant/{trust,corrections}.js`, `services/recruiterAssistant/{digest,replay}.js`, `database/recruiterAssistant/{trust,corrections,replays,report,ownerActs}.js`, `services/recruiterAssistant/{ownerActs,uploads}.js` (migrations 0127, 0128) + `{lib,services}/recruiterAssistant/{repeats,waiting}.js` (waiting drafts: `docs/architecture/recruiter-assistant-drafts.md`) (red flags, the replied message, one opening per driver, one "Needs you" per chat in 15 minutes: `docs/architecture/recruiter-assistant-scans.md`), `services/process/childProcess.js` (shared with the leads child), `database/recruiterAssistant/*` (migration 0115), `lib/recruiterAssistant/{settingsRules,messages}.js`, `server/routes/recruiterAssistantInternalRoutes.js`, `server/routes/settings/recruiterAssistantRoutes.js`, `bot/handlers/recruiterAssistantHandlers.js`, `admin/src/pages/settings/RecruiterAssistantTab.jsx` + `recruiterAssistant/`. `docs/architecture/recruiter-assistant.md` |
| A lead its own form answers rule out: which answers (pure), the deal closed as Lost | `services/facebookLeadScreening/` (`rules.js`, `close.js`), ids in `config/facebookLeadScreening.json` |
| **Whose number texts a lead** (Bitrix assignee → recruiter → send) | `services/facebookLeadSmsSender.js`, `services/bitrix24Service.js` (`waitForCrmAssignee`), `database/ringcentral/recruiters.js` (`bitrix_user_id`, `recruiterCanSendSms`) |
| Per-recruiter RingCentral credentials → an access token | `services/ringCentralOAuthService.js` (the only place a JWT or a refresh token becomes a bearer token) |
| Recruiter self-onboarding ("sign in with RingCentral") | `services/ringCentralConnectService.js`, `server/routes/ringcentralConnect/{index,pages}.js`, `database/ringcentral/connectSessions.js` |
| Keeping recruiter logins alive (7-day refresh tokens) | `services/ringCentralTokenRefreshService.js` |
| Keeping the inbound-SMS subscription in step with the roster | `leads-bot/webhook/rc_subscription.py` |
| Facebook OAuth self-serve connect, Graph client, crypto, formatting | `services/facebookConnectService.js`, `facebookGraphService.js`, `facebookCrypto.js`, `facebookLeadFormatter.js` |
| Bitrix24 CRM lead create/update + field mapping | `services/bitrix24Service.js`, `bitrix24LeadMapper.js`, `bitrix24FieldMapLoader.js`, `bitrix24FieldCatalog.js`, `config/bitrix24LeadFieldMap*.json` |
| Bitrix24 settings entered in the app (DB over env, webhook encrypted) | `database/bitrix.js`, `database/migrations/0009_bitrix_settings.sql`, `server/routes/settings/bitrixRoutes.js` (GET/PUT), `admin/src/pages/settings/ringcentral/BitrixSettingsForm.jsx` |
| "Is Bitrix aligned?" — the admin diagnosis | `services/bitrix24DiagnosticsService.js`, `server/routes/settings/bitrixRoutes.js`, `admin/src/pages/settings/ringcentral/BitrixCard.jsx` |
| Mapping recruiters to Bitrix users (the automap + the row picker) | `services/recruiterBitrixMapping/` (`directory.js` reads `user.get`, `match.js` is the pure decision, `index.js` previews and applies), `server/routes/recruiter/bitrixMappingRoutes.js`, `admin/src/pages/settings/ringcentral/BitrixAutomapPanel.jsx`, `RecruiterCard.jsx` |
| **Reporting a lead's hiring stage back to Meta** (Bitrix pipeline 0 → Conversions API for CRM) | `services/metaCrm/stageEvents.js` (pure: the stage → event mapping, the seven-day window), `services/metaCrm/capiClient.js` (the one Graph call; the token travels in the body), `services/metaCrm/stageSync.js` (the 15-minute pass, key `meta_crm_stage_sync`), `database/metaCrmEvents.js`, migrations 0085 and 0087 (the dataset each sent event went to) |
| **Dispatcher Board ↔ Bitrix24** (the Board is truth; questions plus guarded status sync) | pure comparison/schema/evidence/promotion: `lib/boardBitrix/{vocabulary,schema,schemaEvidence,schemaCandidate,names,trucks,compare,wording,replyIntent}.js`; discovery and bounded catalogue/count-only AI: `services/boardBitrix/{schemaDiscovery,schemaAi}.js`; reads/writer: `services/boardBitrix/{bitrixRead,stageSync}.js`; pass/timer: `services/boardBitrix/{pass,timer}.js` (key `board_bitrix_check`); questions: `services/boardBitrix/{ask,reply}.js`, `bot/handlers/boardBitrixReplyHandlers.js`; queue/audit/claim: `database/boardBitrix.js`; last-known-good/candidate schema: `database/boardBitrixSchema.js`; migrations 0088/0098/0099; settings and candidate approval: `services/boardBitrix/admin.js`, `server/routes/settings/boardBitrixRoutes.js`, `admin/src/pages/settings/dispatcherBoard/BoardBitrixCard.jsx`; `docs/architecture/board-bitrix-check.md` |
| **Monitoring → Logs** — every Bitrix write, and every attempt stopped before its write: who, what, why | recorded in the two Bitrix clients (`services/bitrix24DealStages.js` `call`, `services/bitrix24Service.js` lead creation) through `services/activityLog/record.js`; pure: `lib/activityLog/{entry,failureStreak}.js`; data: `database/activityLog.js`, migration 0105; the owner's notice: `services/activityLog/failureNotice.js`; retention: `services/operations/dataRetention.js`; the screen: `services/activityLog/admin.js`, `server/routes/activityLogRoutes.js` (`GET /api/activity-log`, super admins only), `admin/src/pages/LogsPage.jsx` + `pages/logs/LogRow.jsx`; `docs/architecture/activity-log.md` |
| **The Facebook ↔ Bitrix settings page** (Meta CRM credentials: enter, test, save, ON/OFF) | `database/metaCrmSettings.js` (one row, DB over env, token encrypted, the cache), `services/metaCrm/settingsRules.js` (pure), `services/metaCrm/settingsTest.js` (checks a–d), `services/metaCrm/settingsService.js`, `server/routes/settings/metaCrmRoutes.js`, `server/middleware/rateLimit.js`, `lib/security/redactSecret.js`, `admin/src/pages/settings/MetaCrmTab.jsx` + `settings/metaCrm/`, migration 0086; `docs/architecture/meta-crm-settings.md` |
| **Retired** | The Indeed lead intake from a Gmail Apps Script (November 2026). `docs/ARCHIVED_FEATURES.md` |
| Recruiter call KPI leaderboard | `services/recruiterCallSyncService.js`, `services/ringCentralCallService.js`, `server/routes/recruiterRoutes.js`, `server/routes/recruiter/diagnosticsRoutes.js`, `database/ringcentral.js`, `admin/src/pages/RecruiterKpiPage.jsx`, `RecruitersPublicPage.jsx`, `admin/src/pages/settings/ringcentral/RecruiterCard.jsx` |
| Leads admin UI/API | `server/routes/facebookLeadsRoutes.js`, `admin/src/pages/FacebookLeadsPage.jsx`, `LeadsPage.jsx` |

### 4. Driver Operations Module

| Concern | Current files |
|---|---|
| Feedback surveys (multilingual) | `server/routes/questionsRoutes.js` (+ `helpers/surveyBodyHelpers.js`), `bot/senders/questionSenders.js` (send, remember the send, refuse a closed survey), `bot/handlers/surveyCallbackHandlers.js` (answers; a closed survey takes none), `database/questions.js`, `services/translationService.js`, admin `pages/communications/SurveysTab.jsx` + `communications/surveys/*`. The anonymous-feedback flow is separate: `bot/anonymousFeedbackHandlers.js` |
| Broadcasts & scheduled messages | `services/schedulerService.js`, `scheduledMessageUtils.js`, `broadcastTargetService.js`, `broadcastTemplateService.js`, `bot/creatorMessageManager.js`, admin `pages/communications/{SendMessageTab,ScheduledTab,HistoryTab,EditByLinkSection}.jsx` (+ `communications/broadcast/*`) |
| Home-time tracking | `services/homeTimeService.js` (the transition; it closes stays through `services/homeTime/stayClose.js`), `homeTimeRequestService.js`, `homeTimeImportService.js`, `homeTimeConstants.js`, `bot/homeTimeRequestHandlers.js`, `server/routes/homeTimeRoutes.js`, `database/homeTime.js`, admin `HomeTimePage.jsx`; the 12-hour rule (fold / reopen, one day count): `lib/homeTime/briefVisits.js` (pure), `services/homeTime/briefVisits.js`, `database/homeTime/briefVisits.js` (migration 0111) |
| Birthdays (driver + employee) | `services/birthdayService.js`, `employeeBirthdayWishService.js`, `services/employees/` (card, caption, Telegram suggestions), `database/companyEmployees.js`, `assets/birthday/`, `utils/birthdaySort.js`, admin `BirthdaysPage.jsx` (tabs: `CompanyBirthdaysPage.jsx` with its parts in `birthdays/` — the posting time, the table, the add form, their words — and `birthdays/CompanyEmployeesTab.jsx`, with `birthdays/BulkPhotoUpload.jsx` + `birthdays/photoMatch.js` for many photos from a ZIP, read in the browser); the shared modal confirm `components/ConfirmDialog.jsx` + `useModalFocus.js` |
| Group auto-registration & status | `database/groups.js` (`upsertGroup` / `reactivateGroupOnBotJoin` / `deactivateGroup`, re-exported by `database/db.js`), `database/groupRowCache.js` (the message path's 5-minute copy of a `groups` row — every `groups` write clears it), `bot/handlers/captureWriteMemo.js` (identity writes that would change nothing are not re-sent), `services/groupStatusAiService.js`, `groupStatusAiClassifier.js`, `driverGroupAiSyncService.js`, `driverGroupDirectoryService.js`, `driverProfileParse.js`, `driverProfileAiParser.js` |
| Location check-ins | `services/driverLocationMonitorService.js`, `bot/locationCheckinHandlers.js`, `server/routes/locationMonitorRoutes.js`, `database/driverLocationMonitors.js`, admin `LocationMonitorPage.jsx` |
| Central bot wiring & helpers | `bot/bot.js`, `services/recentMessageBuffer.js`, `telegramMention.js`, `telegramHtml.js`, `telegramUrl.js` |
| **Retired** | BOL/POD document forwarding from Datatruck (October 2026): the `datatruck_documents` worker, Settings → BOL / POD and `/api/settings/bol-pod*`. Tables `bol_pod_forwarding_settings` and `datatruck_document_deliveries` remain, unread; `services/datatruckApiService.js` stays for its other users. `docs/architecture/retired-bol-pod.md`. Everything fuel (October 2026): fuel-stop reminders, the fuel risk watch, `lib/fuel/*`, `database/{fuelMonitoring,truckFuelReadings}.js`, `/api/fuel-monitor` and the Fuel Monitor page. Tables `fuel_stop_alerts`, `fuel_monitor_inbox` and `truck_fuel_readings` remain, unread. `docs/architecture/retired-fuel.md` |

> **Driver of the Week voting — REMOVED.** The employee "Driver of the Week"
> voting feature was retired. Its code (bot handlers, API routes, DB helper,
> admin page, API client functions) was deleted. The Postgres tables
> `employee_votes_polls`, `employee_votes_options`, `employee_votes` keep their
> historical data on existing deployments, but are **no longer created** by
> `database/baseline/` — Settings → Retired Leftovers can drop them, and a
> baseline that recreates a droppable table would undo the drop on the next
> boot. No code references them either way.

### 5. Payroll / Bonus / Approval Module

| Concern | Current files |
|---|---|
| Mileage bonus milestone payouts | `services/mileageBonusService.js`, `mileageBonusConstants.js`, `mileageBonusMessages.js`, `roadBonusNotifierService.js`, `bot/mileageBonusHandlers.js` (accounting-only Paid/Rejected buttons), `database/mileageBonus.js`, admin `MileageBonusPage.jsx` |
| Bonus Telegram routing | `database/messageRoutingSettings.js` categories `mileageBonus` and `roadBonus`, admin `settings/TelegramGroupsTab.jsx` |
| **Retired** | The 75¢/mile driver-raise review, its OTP, dispatch teams and the two raise routing categories (October 2026). Tables `dispatch_teams`, `dispatch_team_drivers`, `dispatch_team_members` and `raise_*` remain, unread. `docs/architecture/retired-driver-raise.md` |

### 5a. Finance Monitor Module — retired

| Concern | Current files |
|---|---|
| **Retired** | The Finance Monitor (23 October 2026): money-code capture from the finance group, `lib/finance/*`, `services/finance/*`, `database/finance*`, `bot/handlers/financeCaptureHandlers.js`, the workers `finance_document_reader`, `finance_weekly_report` and `finance_reparse`, the capabilities `finance_message_reading` and `finance_document_extraction`, `/api/finance`, `/api/settings/finance*`, the Finance page and Settings → Finance. `services/documents/pdfTextExtraction.js`, `lib/telegram/fileDescriptor.js` and `tesseract.js` went with their last caller. The six `finance_*` tables remain, unread, droppable in Settings → Retired Leftovers (group `finance`). `docs/architecture/retired-finance-monitor.md` |
| Getting one attachment's bytes out of Telegram (the token-bearing URL never logged or stored; the size refused before and during the transfer) | `services/telegram/fileDownload.js` (`downloadTelegramFile`) — moved out of `services/finance/`; its callers are Safety Approvals' worker and Truck Photos' PDF builder |
| Setting one emoji reaction on a message — the single implementation (only emoji Telegram allows a bot: `services/autoReactionConstants.js`) | `services/telegram/reaction.js` (`setEmojiReaction`, `reactQuietly`); callers: automatic reactions, the driver-group 👍, Truck Photos' 👍, the recruiting group's answer to a tag |

### 5b. Safety Approvals Module

| Concern | Current files |
|---|---|
| A Telegram message as stored; why a forum-topic message is not a reply | `lib/safetyApprovals/messageShape.js` (pure) |
| Which messages are the post, and which are Safety's answer | `lib/safetyApprovals/bundle.js` (pure) |
| Is a Safety message a decision; the #Approved / #NotApproved hashtags; a condition ("if CLH is clean") is not one | `lib/safetyApprovals/trigger.js` (pure) |
| Safety answering the bot's own post: "not yet" withdraws it; plain words read by Claude | `lib/safetyApprovals/{withdrawal,botPostReading}.js` (pure), `services/safetyApprovals/botPostReply.js`, migration 0112 |
| Where the rules stop: Claude decides from the whole conversation; the one, late, taken-back question | `lib/safetyApprovals/judge.js` (pure), `services/safetyApprovals/{judge,questions,publish}.js`, migration 0113 |
| A post's names, job line and phone, read without a model | `lib/safetyApprovals/postDetails.js` (pure) |
| Who a hashtag decides about (a team must be named) | `lib/safetyApprovals/hashtagDecision.js` (pure) |
| A model's reading cut down to what the messages prove | `lib/safetyApprovals/reading.js` (pure: `verifyReading`, `documentsFor`) |
| The card, the topic link, the link to the post | `lib/safetyApprovals/announcement.js` (pure) |
| Settings, captured messages, the review queue, what was posted (and withdrawn) | `database/safetyApprovals/{settings,messages,reviews}.js`, migrations 0069, 0077, 0112 and 0113 |
| Capture and the bot seam above it (which also hands a reply mentioning the bot to the hiring stages, in its own try) | `services/safetyApprovals/captureService.js`, `bot/handlers/safetyApprovalHandlers.js` (thin; passes `ctx.botInfo`) |
| Reading a decision and posting it | `services/safetyApprovals/{reviewer,postLocator,decide,aiReading,aiContext,announcer}.js`; worker `services/safetyApprovals/worker.js`, key `safety_approvals`, capability `safety_approval_reading` |
| Settings → Safety Approvals | `server/routes/settings/safetyApprovalRoutes.js`, admin `settings/SafetyApprovalsTab.jsx`, `admin/src/api/safetyApprovals.js` |

### 5c. Hiring Stage Proposals (Bitrix deal stages from the General topic)

| Concern | Current files |
|---|---|
| What leaves for a model (no SSN, no phone); the phones a deal is found by | `lib/hiringStages/redact.js` (pure) |
| A candidate's conversation as the model reads it | `lib/hiringStages/conversation.js` (pure) |
| Which answers may become a proposal (real stage, forward only, real quote) | `lib/hiringStages/proposal.js` (pure) |
| The Bitrix topic's messages and their buttons (each names the driver and links the post) | `lib/hiringStages/messages.js` (pure) |
| Whether a candidate is certain enough to create a Bitrix record for | `lib/hiringStages/identity.js` (pure) |
| The name a creation writes — the post's words in Safety's spelling and order, by rules | `lib/hiringStages/displayName.js` (pure) |
| When a placeholder deal title ("No name") may be offered a rename — never the Board's or home time's pipeline | `lib/hiringStages/placeholder.js` (pure) |
| When a reply that mentions the bot is a person asking for a lead (the bot's username from `ctx.botInfo`, never hard-coded), which copy of the post is current, and the reaction that answers | `lib/hiringStages/botRequest.js` (pure) |
| The conversation queue (and who asked for it, `requestThread`), the proposals, the creation claim, the notices, the rename offers | `database/hiringStages/{threads,proposals,crmRecords,notices,renames}.js`, migrations 0076, 0100, 0104, 0106 |
| Bitrix deals: find, stages, the stage move, the two adds, the placeholder rename (`crm.deal.update` TITLE, `crm.contact.update` NAME / LAST_NAME), a record read whole (`getRawRecord`) | `services/bitrix24DealStages.js`, `services/hiringStages/{dealFinder,stagePlan}.js` |
| No open deal: the conversation's own deal, closed, rejected, or create | `services/hiringStages/noDeal.js` |
| Renaming a placeholder deal, by button only | `services/hiringStages/rename.js` (the only caller of `renameDeal` / `renameContact`) |
| One card per driver in the Bitrix topic (re-post on a question, edit on an answer) | `services/hiringStages/card.js`, `database/hiringStages/cards.js`, migration 0101 |
| Creating a missing contact + deal, at most once | `services/hiringStages/crmCreate.js` (the only caller of `crm.contact.add` / `crm.deal.add`) |
| Queueing from capture; reading and proposing | `services/hiringStages/{conversationQueue,reviewer,stageRead,propose,aiReading,groupMessages}.js` (`reviewer.js` the read and its retries, `stageRead.js` the stage read both reads share); worker `services/hiringStages/worker.js`, key `hiring_stage_proposals`, capability `hiring_stage_reading` |
| A person asking for a lead with a tag: the post as it is now (refreshed, or rebuilt from `reply_to_message`), queued with a one-minute settle, 👀; the read that creates without waiting for a stage, overrides a Skip, and answers 👍 / 🤷 | `services/hiringStages/requestQueue.js` (from capture), `services/hiringStages/requested.js` (from the reviewer) |
| The buttons | `bot/handlers/hiringStageHandlers.js` (thin) → `services/hiringStages/actions.js` |
| The switch and history | `admin/src/pages/settings/HiringStagesCard.jsx` inside Settings → Safety Approvals |
| The CDL photo of a tagged lead (14 November 2026): what is printed on a CDL and what a reading may say; whose card it is (the post's name, or the CDL's for a creation); where each value goes, the comment, the card's words | `lib/hiringStages/{cdlFields,cdlName,cdlWrite}.js` (pure) |
| Reading it (capability `hiring_cdl_reading`, the owner's providers, photos in memory) and writing it (one update per record, one comment, audited `hiring_stage.cdl`, never a value kept) | `services/hiringStages/{cdlReading,cdlStep,cdlBitrix}.js` (called from `requested.js`); `database/hiringStages/{cdlReads,cdlFieldMap}.js`, migration 0108; `server/routes/settings/hiringCdlRoutes.js`; `admin/src/pages/settings/recruiting/CdlFieldMapCard.jsx` (Safety Approvals → 6). `docs/architecture/hiring-cdl-reading.md` |

### 5d. Truck Photos (hand-over / return photos → a PDF to one person)

| Concern | Current files |
|---|---|
| Is a message `outbound` / `inbound`, and is it bare | `lib/truckPhotos/trigger.js` (pure) |
| Who may mark (never the driver of a solo group with a known account) | `lib/truckPhotos/whoMayMark.js` (pure) |
| Which photos; how many per PDF | `lib/truckPhotos/{selectPhotos,chunk}.js` (pure) |
| What the PDF and the private failure message say | `lib/truckPhotos/{pdfLayout,pdfText,failureText}.js` (pure) |
| Who sent a message, a photo's largest size, a picture sent as a file, the real reply target | `lib/telegram/messageParts.js` (pure; shared with Safety Approvals) |
| Settings, the photo buffer (file ids only), the reports, the driver's accounts | `database/truckPhotos/{settings,photos,reports,driverContext}.js`, migration 0096 |
| Remembering photos; noticing the word, the claim and the queue | `services/truckPhotos/{capture,triggerHandler}.js`, `bot/handlers/truckPhotoHandlers.js` (thin observer) |
| Making the PDF and sending it | `services/truckPhotos/{pipeline,aiCheck,pdf,sendParts,deliver,truckForCover,uncheckedNotice}.js`; capability `truck_photo_handover`; key `truck_photo_reports` |
| Correcting a PDF from a person's reply | `services/truckPhotos/{correction,correctionRead,rebuild,profileQuestion}.js`, `lib/truckPhotos/{correctionActions,correctionText}.js`, `database/truckPhotos/corrections.js`, `bot/handlers/truckPhotoCorrectionHandlers.js`; capability `truck_photo_correction`; migration 0109 |
| The hourly pass (a claim left behind by a restart) | `services/truckPhotos/sweep.js`, on the scheduler's retention tick |
| Settings → Truck Photos | `server/routes/settings/truckPhotoRoutes.js`, admin `settings/TruckPhotosTab.jsx`, `admin/src/api/truckPhotos.js` |

### 6. AI / Insights Module

| Concern | Current files |
|---|---|
| LLM clients | `services/groqClient.js` and `services/geminiClient.js` are **compatibility façades** over `services/ai/router.js` since Stage 5c — they own the vocabulary their ~40 call sites use (model chains from the environment, the rate-limit/auth predicates, Gemini's JSON helpers) and no transport at all. The direct fetch loops were deleted rather than left beside the router: two live paths to one API is how the two stop agreeing, and the unexercised one is the one that rots. The router's transports are `services/ai/adapters/{openaiChat,gemini,anthropic}.js` (one attempt each, no policy); `services/ai/requestShape.js` turns a prompt into each wire format's shape. |
| Asking the owner when still not sure, and the lessons kept from the answers | `services/ai/learning/hooks.js` (the lessons block per scope, cached; queues a question for an `uncertain` decision that passed `learning`), `askOwner.js` (one question out at a time, through `notify`), `answer.js` (the reply gates, the lesson, "Understood: … Saved"), `accountingReasons.js` (a "Not charging" reason, no driver name), `lib/ai/lessons.js` (pure: scopes, masking, the words, the prompt block), `database/aiLessons.js`, `bot/handlers/lessonReplyHandlers.js`, `server/routes/settings/aiLessonsRoutes.js`, `admin/src/pages/settings/ai/LessonsCard.jsx`. `docs/architecture/ai-learning.md` |
| A task's own providers, in the owner's order (none chosen for a task that needs a choice: nobody asked) | `lib/ai/providerChoice.js` (pure), `services/ai/capabilityProviders.js` (read for the router through the capability gate's cache), `services/ai/router.js` (`providerOrder`), `services/ai/escalation.js` (`alongOwnOrder`), `database/aiSettings.js` `setCapabilityProviderOrder`, migration 0107, `server/routes/settings/aiCapabilityProvidersRoutes.js`, `admin/src/pages/settings/ai/CapabilityProvidersCard.jsx` |
| Free models first, Claude when they are not sure; which models can see a picture | `services/ai/escalation.js` (the tiers: free → Claude Sonnet/Haiku → other paid; never imports the router, which hands it its one-pass runner), `lib/ai/escalation.js` (pure: which capabilities escalate, the 85% bar, "unclear", confidence parsing, the Claude chain, `PAID_ONLY` — never a free model), `lib/ai/vision.js` (pure: vision-capable models, image parts) |
| Message labelling for Driver Retention | `services/aiAnnotationService.js` (`annotateChatLogs`; only a message with a leaving cue reaches a model), called by `services/retention/chatAnnotator.js` (job `chat_annotation`). AI Reports / Insights were removed on 2026-10-30 — `docs/architecture/retired-ai-reports.md` |
| **Prompt-injection protection / untrusted-text fencing** | `services/aiAnnotationService.js` (`sanitizeForPrompt`) |
| Live Locations — map of all active units (location + load + ETA) | `services/liveLocationsService.js`, `server/routes/liveLocationsRoutes.js`, admin `LiveLocationsPage.jsx`; reuses `liveLocationResolver`/`samsaraLocationService`/`driveHosEldService`/`datatruckLoadService`/`etaRoutingService`/`geocoder`. See `docs/architecture/live-locations.md`. |
| Driver safety captions | **External** (`samsara-integration`), not in this repo |

> **Retired:** "Ask-the-Data" (`aiAskService.js`, `AskDataPanel.jsx`, `POST /api/ai-ask`)
> and "Chat Monitor" (`ChatLogsPage.jsx`, `GET /api/chat-logs`) were fully removed.
> See `docs/architecture/retired-ai-ask-chat-monitor.md`.

**AI safety invariants — verify before any AI change:**
- Untrusted driver text is sanitized before the retention labelling model sees
  it: `sanitizeForPrompt` in `services/aiAnnotationService.js` removes
  `driver_transcript` and `model_draft` tags, neutralizes code-fence markers and
  truncates. Covered by `tests/aiAnnotation.test.js`. (The `<driver_transcript>`
  fence and `tests/aiTranscriptFence.test.js` went with AI Reports / Insights on
  2026-10-30.)

### 7. Admin / Settings Module

| Concern | Current files |
|---|---|
| React admin panel (Vite) | `admin/` → `admin/src/App.jsx`, `api.js`, `pages/*.jsx`, `components/Shared.jsx`; built to `admin/build/`, served at `/admin` |
| **Which page the panel is on** | `admin/src/navigation/pageKeys.js` (pure) owns the vocabulary: `PAGE_KEYS`, `LEGACY_PAGE_KEYS` for keys that became tabs (each lands on its exact tab), `resolveRoute`, and the hash helpers; `navigation/useTabRoute.js` lets a page take its open tab from the address. `App.jsx` `PAGE_COMPONENTS` says what each key renders; `components/AdminSidebar.jsx` `NAV_SECTIONS` says where each key appears. **Those three lists are the same vocabulary authored three times and `navigation/pageKeys.test.jsx` holds them to each other** — a typo used to miss the lookup and render Driver Groups in silence. The admin page is the URL HASH and the tab its second half (`/admin#settings/board`); the path only chooses between the admin shell and the two public pages. Where each function lives and why: `docs/redesign/structure.md`. |
| Settings (ELD creds, RingCentral, integrations) | `server/routes/settingsRoutes.js` (`/api/settings`), `database/eldSettings.js` |
| **The deployment's settings (Settings → Secrets)** | boot: `config/appSecretsBoot.js` → `config/appSecretsFetch.js` (first statement of every entrypoint, before `config/config.js`); rules: `lib/appSecrets/envFile.js`, `lib/appSecrets/rules.js` (pure); storage: `database/appSecrets.js`, migration 0091; `services/appSecrets/secretsService.js`, `telegramTokenCheck.js`; `server/routes/settings/appSecretsRoutes.js` (super admins only, `requireSuperAdmin`); `admin/src/pages/settings/secrets/` — `app-secrets.md` |
| Permissions / feature toggles | `services/groupAccessService.js`, `groupAccessConstants.js`, `bot_access_settings` table, admin `GroupAccessPage.jsx`; env flags via `isEnabled()` in `index.js` |
| Logs / sent-message browser | `server/routes/botMessagesRoutes.js` (`/api/bot-messages`), `services/botMessageAdminService.js`, `admin/src/pages/communications/HistoryTab.jsx` — database-backed; it does not read any log file |
| Health / config | `server/routes/healthRoutes.js` `/api/health` (`runHealthCheck` pings DB + Meta creds; the container's `HEALTHCHECK` in the `Dockerfile` curls it), `config/config.js`, `config/telegramBotTokens.js`, `.env.example` |
| Auth | JWT (HS256-pinned `authMiddleware`), bcrypt login w/ per-IP rate limiting, `internalSharedSecretGuard` |
| Presenter remote | `server/routes/remoteRoutes.js` (`/remote` plus an explicit allow-list for `remote.css`, `remote-mqtt.js`, `remote-app.js`). It pairs through a **public MQTT broker** and keeps no server state at all, because the deck it controls is a standalone file that can run from a laptop's file system. `docs/brief/features.md` §4 holds the wire protocol; `tests/remoteMqttLite.test.js` asserts its bytes. (A second hosted deck at `/qbq`, which paired through this server over SSE, went with QBQ/SOS.) |
| Public product page | `server/routes/healthRoutes.js` serves `/presentation` plus an explicit allow-list for `presentation.css` and three scripts split along real seams: `presentation-engine.js` (map projection, generated world SVG, marker primitives), `presentation-scroll.js` (the scroll/scene framework and the EN/RU state), `presentation-scenes.js` (the scenes, which register with both). `tests/presentationPage.test.js` guards the load order and the asset allow-list |

### 8. Shared Infrastructure Module

| Concern | Current files |
|---|---|
| DB pool/connection | `database/pool.js` is the **single** place the `pg.Pool` is created (`max=5`, idle connections kept 10 minutes with TCP keepalive — a reconnect through the hosted pooler is metered egress — SSL auto-detect, `query()`, `ping()`); per-feature `database/*.js` modules require it directly so the module graph stays acyclic. Being the single query boundary, it also does two things for every query: feeds the transfer meter (below) and tags an infrastructure failure with `dbFailure` so a route can name the cause. Neither can fail a query, and the error object is rethrown unchanged (`err.code` stays the SQLSTATE). `database/db.js` re-exports pool/query/ping for the legacy `require('./db')` seam and owns `initializeDatabase()` (baseline `schema.sql`, then forward migrations via `database/migrate/`). |
| Migration system | `database/migrate/` (runner + `schema_migrations` ledger), `database/baseline/*.sql` (baseline segments → generated `schema.sql`), `database/migrations/*.sql` (versioned run-once). See `docs/database/migration-notes.md`. |
| Per-feature DB helpers | Focused modules under `database/` (one per table family, each requiring `pool.js` directly) — e.g. `database/botUsers.js`, `mileageBonus.js`, `homeTime.js`, `eldSettings.js`, `driverLocationMonitors.js`, `ringcentral.js` |
| External API clients | Telegram (`bot/bot.js`), RingCentral (`services/ringCentralSmsService.js`, `ringCentralCallService.js`, `leads-bot/sms.py`, `leads-bot/rc_inbound_subscription.py`), Bitrix24 (`services/bitrix24Service.js`), Samsara GPS (`services/samsaraLocationService.js`), Drive HoS/Factor/Leader ELD (`services/driveHosEldService.js`), Datatruck (`services/datatruckApiService.js`, `datatruckLoadService.js`), Meta Graph (`services/facebookGraphService.js`), Groq/Gemini clients |
| **Idempotency ledger** — sent-message registry | `services/botSentMessageRegistry.js` (monkey-patches `telegram.callApi` → records every send/edit/copy/forward into `bot_sent_messages`). Comment: *"Never turn a successful Telegram send into a retry and duplicate."* |
| Retry / backoff / circuit breaker | `index.js` (child restart backoff + `isCircuitBroken`), `services/liveLocationResolver.js` (`withTransientRetries`), `services/ai/router.js` + `lib/ai/{classify,cooldown}.js` (AI retry-after, failure classification and per-provider cooldown), safe-send wrapper in `bot/bot.js` |
| Background wake scheduling | `services/jobQueueScheduler.js` (durable queues: drain on the producer's event, arm one timer for the earliest due row, slow idle sweep as the backstop), `services/dueTimeWakeTimer.js` (weekly jobs with a stored `next_run_at`), `services/dailyWakeSchedule.js` (once-a-day jobs). All sleeps are capped so a config change applies without a restart; a failed send re-arms on the short retry cadence. Replaced the fixed 5s/15s/60s polls — see `APP_BRIEF.md` §7. |
| Outbound AI image preparation | `services/aiImagePrep.js` — EXIF-rotate, bound the long edge, re-encode JPEG, strip metadata for **every** image sent to a model. Shrinks only the transient outbound copy; stored originals stay untouched. Do not add a `toString('base64')` image path that bypasses it. |
| Logging / error handling | `console` structured prefixes (`[DB]`, `[API]`, `[LEADS]`, `[SHUTDOWN]`), global `uncaughtException` / `unhandledRejection` handlers (suppresses Telegram 409 polling conflicts), and `server/middleware/failureResponse.js` — `sendFailure()` for a handler's own catch plus the **terminal Express error handler**, mounted last in `server/api.js`. Before it, an error escaping a handler produced Express's HTML stack page, which the admin's fetch layer misread as a stale bundle. |
| **Failure classification** | `lib/database/failureClassification.js` (pure) turns a pg/socket error into `DB_UNAVAILABLE` / `DB_TIMEOUT` / `DB_QUOTA` / `DB_PERMISSION` + a 503 and a human sentence; an ordinary SQL error stays unclassified on purpose. `admin/src/utils/pageFailure.js` is the browser half of the same vocabulary, and `admin/src/components/{PageFailure,PageErrorBoundary}.jsx` render it per section. |
| **Settings sections that are not integrations** | Under Settings → Telegram Bot: `admin/src/pages/settings/NotificationsTab.jsx`, **Where the Bot Posts** since November 2026 (where Wenze's own notices go, plus the two bonus groups from `TelegramGroupsTab.jsx`, which were their own section; the channel Wenze is answered on moved to Settings → AI → Wenze's Questions, `WenzeQuestionsTab.jsx`) and `settings/bot/{AutoReactionsPanel,GroupAccessPanel}.jsx` as **two sections with an address each** (`#settings/reactions`, `#settings/access`) — grouping them under one key resolved a held `#group_access` link and then opened the other screen. Sections and groups: `admin/src/pages/settings/sections.js`. |
| **Economy mode** | `lib/operations/economyMode.js` (pure: the dated switch, the pause list, the slowed intervals) and `services/operations/economy.js` (holds the paused services at boot and starts them when `ECONOMY_MODE_UNTIL` passes). Paused passes that share a timer with live work are refused inside `withRunRecord`. See [`economy-mode.md`](economy-mode.md). |
| **Database transfer meter** | `database/transferMeter.js` (in-memory accounting, no I/O — so `pool.js` can call it without a cycle), `database/transferUsage.js` (persists to `database_transfer_usage`, one row per UTC month), `services/databaseUsageService.js` (60s flush + one warning per threshold at 80/90/95%), `server/routes/systemRoutes.js` (`GET /api/system/database-usage`, in-memory, no query), `admin/src/components/DatabaseUsageBanner.jsx` — the ONE component `App.jsx` renders outside `PageErrorBoundary`, so it guards its own payload shape (`usable()`) and can never throw: a render error there would unmount the whole panel with nothing to catch it. Estimates, clearly labelled as such; **never throttles a query**. See `APP_BRIEF.md` §7. |
| **Pure helpers / constants** — the bottom layer | `lib/` — modules with no I/O and no mutable state, in domain subdirectories: `lib/security/facebookCrypto.js`, `lib/rbac/roleKeys.js`, `lib/drivers/{driverGroupTitle,driverProfileParse}.js`, `lib/telegram/telegramUsername.js`, `lib/geo/distance.js`, `lib/database/{failureClassification,queryLabel}.js`, `lib/decisions/{rollbackSafety,sources,confidence}.js`, `lib/operations/{runHealth,healthTransitions,backgroundServiceCatalog,learning,thresholdProposal}.js`, `lib/recruiting/{workingHours,quietHours,reachability,readiness,replyGuard,thread,privateChatText}.js`. They used to live in `services/`, a layer ABOVE the database, which forced nineteen `database/**` modules to depend upward; `database/**` now depends on nothing above it. See [`lib/README.md`](../../lib/README.md) for the charter and the rule for adding to it. |

---

## Façade + package shape (where a named file is now a directory)

Many entries above name a file that is a **composition-or-re-export-only
façade** over a sibling package. The import path is the stable seam; the
implementation is one module per responsibility. No hand-written file in the
repository exceeds 500 lines (`npm run lint:filesize`, no baseline).

| Façade (stable import path) | Package |
|---|---|
| `database/homeTime.js` | `database/homeTime/{settings,driverState,roadHistory,briefVisits,requests}.js` |
| `database/facebookLeads.js` | `database/facebookLeads/{connectSessions,pageConnections,webhookEvents,autoMessages,recruiterMessages,smsMirrors,recruiterDm}.js` |
| `database/ringcentral.js` | `database/ringcentral/{kpiMath,secrets,leaderboardCache,settings,recruiters,recruiterRosters,calls,kpiQueries,connectSessions}.js` — **explicit key list**, so the package's internal helpers (and the leaderboard cache's read-through and invalidation) stay private |
| `server/routes/settingsRoutes.js` | `server/routes/settings/{eld,ringcentral,messageGroup,samsara,safetyEvent,bitrix,retiredLeftovers}Routes.js` |
| `server/routes/homeTimeRoutes.js` | `server/routes/homeTime/{rowShaping,tracker,import,settings,groupAccess}Routes.js` — registration ORDER is load-bearing |
| `server/routes/facebookConnectRoutes.js` | `server/routes/facebookConnect/{connectPages,internal,oauth}Routes.js` — one guard per file, two different auth models |
| `services/liveLocationsService.js` | `services/liveLocations/*.js` |
| `services/mileageBonusService.js` | `services/mileageBonus/*.js` — `runState.js` owns the run lock |
| `bot/senders.js` | `bot/senders/{messageText,mediaSender,questionSenders,broadcastSenders,confirmationSenders}.js` |
| `services/operations/healthObservations.js` | `services/operations/observations/{shape,integrations}.js` — the façade keeps the ledger-driven worker half and `gatherAllObservations`; `shape.js` owns the one shape every observation takes, so a component cannot answer two different things in one payload |
| `leads-bot/webhook_server.py` | `leads-bot/webhook/{meta_signature,hub_client,telegram_client,connect_command,ringcentral,rc_subscription}.py` |

Admin pages follow the same shape — a container that only lays out and wires,
over `admin/src/pages/<area>/` holding data hooks and presentational sections:
`homeTime/`, `broadcast/`, `liveLocations/`,
`groups/`, `facebookLeads/`, plus
`admin/src/components/shared/` for the message-composer pieces.

---

## Idempotency & dedupe ledgers (do not weaken)

| Table / mechanism | Guards against |
|---|---|
| `bot_sent_messages` (via `botSentMessageRegistry.js`) | Duplicate Telegram sends; also powers the admin message browser |
| `facebook_webhook_events` (key `leadgen:<pageId>:<leadgen_id>`) | Duplicate lead creation from Meta webhook |
| `facebook_seen_senders` | Duplicate Messenger sender handling |
| `facebook_lead_sms_mirrors` | Two-way SMS reply mis-routing / duplicates |
| `service_runs` | Duplicate scheduled runs (e.g. a birthday wish sent twice after a restart) |
| `responses` (`ON CONFLICT (driver_id, question_id) DO NOTHING`) | Duplicate survey answers |
| `mileage_bonus_runs` | Double milestone runs |
| `meta_crm_events` UNIQUE `(leadgen_id, event_name)` | A lead's hiring stage being reported to Meta twice |
| `hiring_stage_crm_records` UNIQUE `(chat_id, root_message_id)` + partial UNIQUE `(phone)` while in flight; each step recorded before its Bitrix call | A second Bitrix contact or deal for the same candidate — on a retry, a timeout or the same driver posted twice |
| `hiring_stage_notices` UNIQUE `(chat_id, root_message_id, notice_key)` | The same "created" / "ambiguous" / "Bitrix error" notice posted twice in the Bitrix topic |
| `hiring_stage_renames` UNIQUE `(chat_id, root_message_id, deal_id)` + one open per conversation; a press claims `pending → applying` | A placeholder deal offered for renaming twice, or renamed twice by two presses |

---

## Risks & "Do NOT touch yet" (for future refactors)

| Area | Risk | Guidance |
|---|---|---|
| `bot/bot.js` | Central Telegraf wiring; handler order matters (specific `bot.action` before generic `callback_query`). | Never reorder handlers casually. Add new handlers next to related ones. |
| `aiAnnotationService.js` fencing | Removing the fence exposes prompt injection from driver chat. | Keep `sanitizeForPrompt`. |
| `index.js` orchestration | Ordering/backoff/circuit-breaker prevent OOM restart loops. | Do not remove the circuit breaker or `--max-old-space-size` caps. |
| `database/db.js` (~3,500 lines) | Huge shared query surface used everywhere. | Split *by moving functions into existing per-feature `database/*.js` files one at a time*, re-exporting from `db.js` to preserve imports; run tests after each move. |
| `database/schema.sql` | GENERATED baseline (from `database/baseline/*.sql`), auto-applied on startup (`IF NOT EXISTS`). New changes go in `database/migrations/`, not here. | Never hand-edit `schema.sql` (run `npm run build:schema`). Never add destructive `DROP`/`ALTER ... DROP`. New columns must be nullable or defaulted. Back up before any manual migration. |
| Telegram polling tokens | Two bots must use distinct tokens (enforced in `index.js`). | Never share `BOT_TOKEN` with the leads bot or the Samsara service. |
| Samsara repo coupling | Both apps read the `groups` table. | A `groups` schema change affects **both** repos — check both before shipping. |

## Suggested (optional, future) move order — smallest & safest first

Documentation-first. Only do a code move if it is clearly low-risk, one module
at a time, tests green after each step, imports preserved (re-export shims), no
public function renames.

1. **Docs only (this PR).** This map + the pre-deploy checklist. No code moved.
2. **Consolidate DB helpers.** Move feature-specific query functions out of the
   monolithic `database/db.js` into the matching `database/<feature>.js`,
   re-exporting from `db.js` so every existing `require('database/db')` keeps
   working. One feature per PR.
3. **Group services by module** (optional, later) into `services/<module>/`
   subfolders (safety already external), updating `require` paths mechanically
   and running tests after each folder. Only if the team wants it — the flat
   `services/` folder works fine today.

**What should NOT be touched yet:** `bot/bot.js` internals, `index.js`
orchestration, the AI fencing, any idempotency
ledger, `schema.sql` table definitions, and the Samsara separation.

## How to run / test / build (verified from `package.json`)

| Task | Command |
|---|---|
| Install | `npm install` (root) — `postinstall` also builds the admin panel |
| Start (prod) | `node index.js` in the Docker image (`Dockerfile` `CMD`; heap cap from its `NODE_OPTIONS`) |
| Start (local) | `npm start` (the same `node index.js`) |
| Dev | `npm run dev` |
| **Tests** | `npm test` → `npm run lint:undef && npm run lint:imports && node --test --test-concurrency=1 tests/*.test.js && python -m unittest discover -s leads-bot -p "test_*.py"` |
| Scope gates | `npm run lint:undef` (undefined identifiers — the check a build is not), `npm run lint:imports` (an import naming something its module does not export) |
| Node tests only | `node --test --test-concurrency=1 tests/*.test.js` (85 files) |
| Admin build | `npm run build --prefix admin` |
| DB init / seed | `npm run init-db`, `npm run seed-admin` |

Deployment target: **Coolify on the Hostinger VPS**, one container built from
the root `Dockerfile`; `index.js` spawns the Python leads worker inside it
(`docs/deployment/hostinger-coolify.md`). The Samsara poller deploys from its
own repo.
