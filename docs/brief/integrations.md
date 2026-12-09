<!-- Part of the App Brief. Read ../../APP_BRIEF.md first — it holds the
     purpose, the topology and the "must not break" list. -->

# §6. Integrations and configuration

| Integration | Config source | Used by | Failure behavior |
|---|---|---|---|
| **Telegram** (Telegraf 4) | `BOT_TOKEN`, group IDs in `config/config.js`; IPv4 agent | everything | `safeSend` does 429-aware retries with backoff and rethrows permanent errors (403 / chat not found / deactivated / upgraded) immediately — it does **not** downgrade HTML to plain text; a feature that wants that fallback does it itself (the ETA updates did, until they were removed in October 2026). 409 polling conflicts are suppressed, not fatal |
| **Datatruck** (the company TMS, read-only) | `DATATRUCK_API_TOKEN`, `DATATRUCK_COMPANY` | loads (the application's only lookup of a driver's current load since the pinned-load reading was removed on 2026-10-23 — `docs/architecture/retired-dispatch-eta.md`; the Dispatcher Board is the dispatchers' own sheet, which the application reads for Home Time and as the truth the Board ↔ Bitrix check compares Bitrix with), Live Locations, the load lifecycle watch, mileage bonus, return-to-road detection, the Gross Grand Prix displays (read by the server, never the page), and the Board ↔ Wenze ↔ Datatruck comparison on Settings → Dispatcher Board (driver list + a week of orders, on request, at most once per 10 minutes). BOL/POD forwarding was removed in October 2026 (`docs/architecture/retired-bol-pod.md`) | features skip the tick or show no load; there is no pinned-message or chat-history fallback any more |
| **Samsara + Drive HoS ELD** | admin **Settings** takes precedence over env. The **Samsara** credential lives in `samsara_settings` (Settings → Samsara) and is shared with the poller; Drive HoS keys and the provider switches stay in `eld_settings`. A Samsara key typed on the Live Location tab is written to `samsara_settings` too, so the two screens cannot disagree | `/location`, live map and its ETA, return-to-road detection, the load watch, duplicate-unit check, the road clip of a safety event for the race screens (`/fleet/safety-events`, `/cameras/media`, GET only — never a retrieval request — `docs/architecture/gross-race-safety-events.md`). (Fuel alerts were removed in October 2026, and the stats request now asks for `gps` only — `docs/architecture/retired-fuel.md`; `/status` and the ETA updates on 2026-10-23) | GPS fallback chain **Samsara → Factor ELD → Leader ELD** with transient retries (`services/liveLocationResolver.js`) |
| **Dispatcher Board** (since November 2026 the board service `board.wenzellc.com/api/public/v1/board`, key `DISPATCH_BOARD_API_KEY` in Settings → Secrets sent as `Authorization: Bearer`, no redirect followed; before that an external Google Apps Script over the dispatchers' own sheet; read-only) | **The board service:** `DISPATCH_BOARD_API_KEY` (and optional `DISPATCH_BOARD_API_URL`, https only) in Settings → Secrets; while it is set it is the connection. **The old Apps Script:** the address and token saved on Settings → Dispatcher Board (`dispatch_board_settings`, single row, token encrypted), used only when no service key is set, with no env fallback. **Either way `enabled` (on that screen) defaults FALSE** — an integration that switches itself on at deploy starts making requests nobody reviewed | Home Time's home-in / home-out: the status column, read through `services/homeTime/boardPresenceWatch.js`; and, since 29 October 2026, the **source of truth for the Board ↔ Bitrix check** (`services/boardBitrix/`, `docs/architecture/board-bitrix-check.md`), which reads the snapshot and writes nothing to it. Nothing else reads the Board | read every 5 minutes (60–3600s, configurable) by `services/dispatchBoard/poller.js` into `dispatch_board_rows` — the only writer of that snapshot — and by nothing else. Nothing is read until the switch is on and a connection exists. **The board service:** the key travels only in `Authorization: Bearer`, the address must be https, and no redirect is followed. **The old Apps Script:** the token travels in the query string, so exactly one redirect is followed and the token is not re-attached to it. On both, every error leaves through `lib/security/redactUrls.stripUrls` and `last_error` can never hold a URL. See [`docs/architecture/dispatcher-board.md`](../architecture/dispatcher-board.md) |
| **Safety Approvals** (the recruiting Telegram group: read; post in one topic; ask Safety in General when a decision cannot be placed; the Bitrix stage proposals post in a second, Bitrix topic, and only REACT in General to a person's tag asking for a lead) | Settings → Safety Approvals (`safety_approval_settings`, single row): the group, the approved / not approved topic, and the Telegram ids of the Safety people. **`enabled` defaults FALSE, inherits nothing from env**, and needs all three. The Bitrix topic (`bitrix_topic_id`, saved and tested on card 5) is needed before the stage proposals can be switched on | Safety's hire decisions posted per driver: the recruiter's post (CDL photos and words) with the decision and who made it | the bot must be an admin of the group (or have privacy mode off) to see posts. Capture is an observer that never consumes a message or throws at the bot; a `#Approved` / `#NotApproved` hashtag decides with no model; without one, Claude (never a free model) reads Safety's words and `lib/safetyApprovals/reading.js` keeps only what the messages prove; words with a condition ("if CLH is clean") post nothing; the bot's only edit is marking its own post WITHDRAWN when Safety answers it "not yet". See [`docs/architecture/safety-approvals.md`](../architecture/safety-approvals.md) |
| **Truck Photos** (driver Telegram groups: read photos and the words `outbound` / `inbound`; send a PDF to ONE person privately; a 👍 reaction on the word — nothing else in the group) | Settings → Truck Photos (`truck_photo_settings`, single row): the recipient's Telegram user id, the look-back (3 h). **`enabled` defaults FALSE, inherits nothing from env**, and the table refuses it until a test message reached the recipient — who must have pressed Start on the bot | the hand-over / return PDF: the photos re-downloaded from Telegram by file id, re-encoded with sharp and assembled with `pdf-lib` (MIT, pure JS — the one dependency it added), never stored | capture is an observer that never consumes a message or throws at the bot; a failure is told to the recipient privately in fixed words, never in the group; with no AI a bare word still makes a PDF of every photo, anything else makes none. See [`docs/architecture/truck-photo-reports.md`](../architecture/truck-photo-reports.md) |
| **Google Maps** (Routes + Geocoding) | `GOOGLE_MAPS_API_KEY` (environment only — Settings → GMaps went with Route Control) | Live Locations' ETA routing and geocoding, as one option among free OpenStreetMap services | OSRM / Nominatim / Photon answer instead, then a straight-line estimate |
| **Meta / Facebook** | `META_*`, `WEBHOOK_VERIFY_TOKEN`, `FACEBOOK_TOKEN_ENCRYPTION_KEY` | lead capture, Page connect | events are persisted before processing, then retried |
| **Meta Conversions API (CRM)** | **Entered, tested and saved in Settings → Facebook ↔ Bitrix** (`meta_crm_settings`, single row, token encrypted, the panel sees its last four characters only); `META_CRM_DATASET_ID`, `META_CRM_CAPI_TOKEN` are the fallback for a value never saved — the DB row wins once set. The token travels in a request body (or the `Authorization` header for the two reads, `/me` and dataset quality), never a URL, and is scrubbed from every error text (`docs/architecture/meta-crm-settings.md`) | reporting each Facebook lead's hiring stage back to Meta — Lead (every new lead, once) / Qualified / Converted / Lost, keyed by the leadgen id alone (no name, phone or e-mail) — so ad delivery learns which leads become drivers (`services/metaCrm/stageSync.js`) | `blocked` while switched off in Settings or until both values exist; one event per request; five attempts or Meta's seven-day window, then `gave_up`; a pass where every send failed is a failed run |
| **RingCentral** | `RC_*` env → shared pair in `ringcentral_settings`; **per-recruiter** creds live on the `recruiters` row — an OAuth refresh token (preferred) or its own JWT, plus an optional custom client pair (`resolveRecruiterRcAuth` picks: `oauth` > `jwt` > `none`) | lead auto-SMS **as the assigned recruiter**, two-way mirroring, recruiter call KPIs | per-recruiter send falls back to the shared number and says so; refresh tokens are renewed daily and a dead grant is flagged `rc_auth_error`; the inbound subscription carries one `instant?type=SMS` filter per watched extension (pictures arrive through it; RingCentral has no MMS filter) and sheds one recruiter extension at a time if refused (never for a transient error); an `Active` subscription is kept, and a replaced one is deleted only after its successor exists |
| **AI: Anthropic Claude** (October 2026, paid) | Settings → AI → Add a provider → Anthropic Claude (key encrypted in `ai_providers`); `ANTHROPIC_API_KEY` is the env fallback | any AI responsibility, in the place an operator gives it in **Order of providers** — first is primary, the rest fall back in turn — or, for a task with providers of its own (**Providers for one task**, since 14 November 2026: reading a candidate's CDL photo), only if it is on that task's list | through the shared router like every provider: a failure moves to the next model, then the next provider; **skipped entirely while "Free tiers only" is on**. See [§4b](ai-gateway.md) |
| **Telegram user account** (MTProto, Telethon; the Recruiter Assistant, December 2026) and its own **Anthropic key** | Settings → Recruiter Assistant: API ID / hash, a Telethon session made once with `recruiter-assistant/login.py`, an Anthropic key; all write-only, encrypted only under `INTEGRATION_SECRET_KEY` in `recruiter_assistant_settings`, handed to the child in its spawn environment only | `recruiter-assistant/` (the only code in this repo that logs in as a PERSON, the owner) | it reads, and writes only drafts the owner approved with ✅ (send, forward, an album of photos already in Telegram for the owner's HIRING command, mark unread, and one edit: a driver's phone line in the owner's own HIRING card; `recruiter-assistant/sender.py`); a dead login or a refused key stops the worker with exit 78 and tells the owner once; Telegram flood waits are slept through (Telethon). The Claude calls do NOT go through the AI router: own key, own model choice, own daily dollar limit. `docs/architecture/recruiter-assistant.md` |
| **Bitrix24 CRM** | **Entered in Settings → Bitrix24** and stored in `bitrix_settings` (single row, webhook encrypted); `BITRIX24_*` env vars are the fallback for anything never saved — the DB row wins once set. The field maps stay file/env-based in `config/`. **The assignee must be a NUMERIC user id** — a name there is ignored by Bitrix, so leads go to the webhook owner; the form refuses a name, the mapper warns once, and the card reports an env-supplied name as ignored | dual delivery of every Facebook lead **that has a name and a phone number** (a form lead only, never a comment; `lib/recruiting/crmLeadGate.js`), **and reading back who owns it** (`crm.lead.get` → `ASSIGNED_BY_ID`) to pick the SMS sender; and **moving a candidate's deal to another stage** (`crm.deal.update`, `STAGE_ID` only) — when a person presses Move on a recruiting proposal; and, since 13–14 November 2026, **renaming a placeholder deal title** ("No name", empty, digits — `crm.deal.update` `TITLE`, and `crm.contact.update` `NAME` / `LAST_NAME` only for a contact whose own name is a placeholder) — only when a person presses ✏️ Rename on the recruiting card, after the deal is read again and found still the placeholder, open and in a hiring pipeline — never in the Board's DRIVER RELATION pipeline; and, since November 2026, **creating a missing candidate's contact and deal** (`crm.contact.add`, `crm.deal.add`, new records only, stamped `ORIGINATOR_ID = wenze_recruiting`, named in Safety's spelling and order) when the recruiting conversation names one driver with one phone, Bitrix has no open deal, the conversation has no deal of its own (open or closed) and the candidate was not rejected — claimed in `hiring_stage_crm_records` first so it happens once (`docs/architecture/hiring-stage-proposals.md`); and, since 14 November 2026, **writing what a candidate's CDL photo says** — when a person tags the bot under the lead's post, a model the owner chose reads the CDL and ONE `crm.contact.update` and ONE `crm.deal.update` fill only EMPTY fields the owner mapped in Settings → Safety Approvals → 6 (field types read from `crm.contact.fields` / `crm.deal.fields`), never over a filled field, the rest in ONE `crm.timeline.comment.add` on the deal, logged with field NAMES only — no CDL value is kept in Wenze (`docs/architecture/hiring-cdl-reading.md`); and, since 23 November 2026, **closing a Facebook lead its own form answers rule out** (`crm.deal.update` `STAGE_ID` → Lost plus the "Lost reason" field, and ONE `crm.timeline.comment.add` saying why) — only a converted deal still at New Lead or Contacting in pipeline 0, never one a person moved on (`services/facebookLeadScreening/`, `docs/brief/recruiting.md`); and **reading pipeline 0's recently changed deals** to report Facebook leads' stages to Meta; and **pipeline 33 ("6. HOMETIME MONITORING")** for home-time violation alerts — since 11 November 2026 Wenze decides them and moves the driver's card there itself (`docs/architecture/home-time-violation-alerts.md`); and the **Board ↔ Bitrix check**, which discovers the current DRIVER RELATION/Trucks catalogue and compares it with the Board as truth. Its separately confirmed live mode may call `crm.deal.update` for `STAGE_ID` only after strict identity, a 20-minute settle, fresh Board/deal checks and an idempotency claim; AI sees catalogue labels/ids, safe schema metadata and aggregate counts only, and never performs that write. Since 11 November 2026 each question also carries a button per fix the bot can do — a deal's stage, title, driver type or assigned truck — written by `crm.deal.update` only when an allowed person taps it; the Trucks process itself is read for truck numbers only, never asked about or written (owner, 13 November 2026), after Bitrix is read again (`docs/architecture/board-bitrix-check.md`). **Every one of these writes is recorded by the client itself, done or failed, with who, what and why in Monitoring → Logs** (`docs/architecture/activity-log.md`); an attempt stopped before its write — by Wenze's own safety check ("moved meanwhile", no card), or because the read before it got no answer — is recorded by the Board ↔ Bitrix fixes, the status sync, hiring Move / Rename, the home-time card move and the Facebook lead screening (not by the hiring creation, whose "nothing created" stays in `hiring_stage_crm_records`); three times in a row that Bitrix refused or did not answer, for one feature, tell the owner once — a safety check never counts | best-effort for ordinary CRM delivery; the Board sync fails closed on an incomplete read, ambiguous schema/identity, a changed Board/deal or too many candidates. A form answer with no Bitrix field is written into COMMENTS rather than dropped. `POST /api/settings/bitrix/diagnose` reports the whole chain; the webhook URL is a credential and is never returned, only its host |
| **AI: Groq and Gemini** | `GROQ_API_KEY`, `GEMINI_API_KEY` | retention message labelling, group-status classification, driver-profile parsing, home-time intent, translation (AI Reports / Insights were removed 2026-10-30) | provider fallback follows Settings → AI → **Order of providers**; each consumer decides how it degrades when no provider answers — see below |

**Every AI call goes through one router** (`services/ai/router.js`; the full
rules are in [§4b](ai-gateway.md)). `services/groqClient.js` and
`services/geminiClient.js` are compatibility façades over it: the provider a
caller names only says which provider its preferred models belong to. The order
providers are tried in is the admin's — Settings → AI → **Order of providers** —
and a failure moves to the next enabled provider. The one narrowing is a call
that builds Gemini-shaped `contents` (`callGeminiGenerateContent`), which only a
Gemini-adapter provider can serve. Before the router each consumer picked its
own provider and fallback; the last two-way consumer went with the Dispatch
Center ([`../architecture/retired-dispatch-center.md`](../architecture/retired-dispatch-center.md)).

So an AI call is resilient only as far as the enabled providers go: with every
provider off or cooled it throws `AiUnavailableError`, and consumers must
degrade or fail closed — the home-time intent services treat an unavailable
model as "no signal" rather than as a decision. Do not delete a provider as
"redundant" without checking what it serves.

**Driver and candidate text is untrusted.** Each consumer that sends it to a
model keeps it as data — `sanitizeForPrompt` (`lib/ai/untrustedText.js`, used by
retention labelling, `tests/aiAnnotation.test.js`, and Truck Photos' hand-over
check), the Safety Approvals and hiring-stage readers, the after-hours composer. Never remove that handling. (The
`<driver_transcript>` fence and `tests/aiTranscriptFence.test.js` went with AI
Reports / Insights on 2026-10-30.)

**Every image sent to a model goes through `services/aiImagePrep.js`.** It
EXIF-rotates, bounds the long edge to 1600px, re-encodes JPEG and strips
metadata — turning a typical 12 MP phone photo from several megabytes into a
couple of hundred KB, which matters because base64 inflates the payload another
third on the way out of Render. The models downsample internally, so recognition
of unit numbers and document text is unaffected (`tests/aiImagePrep.test.js`).
Two rules: it shrinks only the **transient copy sent outbound** — whatever
persisted the original keeps it untouched as evidence — and it **fails open**,
passing PDFs and undecodable buffers straight through so a model never simply
receives nothing. Callers: `homeTimeImportService`, Safety Approvals'
`aiReading` and Truck Photos' `aiCheck` (a 768 px copy — telling a truck from a
document needs no more) — `dispatchParser/aiRequests.js` went with the Dispatch Center,
`pinnedContext/aiExtraction` with the pinned-load reading, and the Finance
Monitor's `documentReader` with the Finance Monitor (2026-10-23). Do not add a new
`toString('base64')` image path that bypasses it.

### Configuration model

**Where the values live (November 2026):** Coolify holds only `DATABASE_URL`
and `INTEGRATION_SECRET_KEY`; every other setting — the required secrets below
included — is uploaded as a `.env` in **Settings → System → Secrets**, stored
encrypted in the database and put into `process.env` by
`config/appSecretsBoot.js` before `config/config.js` loads. A stored value
overrides Coolify's. The rules: `docs/architecture/app-secrets.md`.

Only **five** environment variables are required (`config/config.js`
`requiredEnv`): `DATABASE_URL`, `JWT_SECRET`, `BOT_TOKEN`, `TELEGRAM_BOT_TOKEN`,
`FACEBOOK_TOKEN_ENCRYPTION_KEY`. **Most other settings carry a hardcoded default
in `config/config.js`** — a deliberate decision so only true secrets live in the
deployment's environment (Coolify), and new non-secret config belongs there as a
default rather than as a new required variable.

**But "has a default" is not universal, and the exceptions are deliberate.** The
two bonus Telegram group IDs (`mileageBonusGroupId`, `roadBonusGroupId`) resolve
to `''` on purpose (the driver-raise review's two were removed with it):
*"deliberately NO hardcoded group-id default"*. When a category has neither a DB
value nor an env value, the message is **not sent** and a clear configuration
error is logged — never a silent send to a stale old group, and never a fallback
to another category's group. Do not "restore the missing default".

**Required-secret validation happens at the startup boundary**
(`assertRequiredConfig()`, called by `index.js` and the db scripts). The
invariant is that **importing `config/config.js` must never terminate the
process** — that is what lets tests import services with no production secrets
(`tests/configStartupBoundary.test.js`). Do not reintroduce an import-time
`process.exit`. One import-time `throw` does exist by design: with
`NODE_ENV=production` and neither `CORS_ALLOWED_ORIGINS` nor
`RENDER_EXTERNAL_URL` set, requiring the module throws.

Several integrations are **runtime-editable in the admin Settings tab and the DB
row wins over env**: `eld_settings`, `ringcentral_settings`, `bitrix_settings`,
`message_group_settings`, `samsara_settings`,
`safety_event_video_settings`. (`bol_pod_forwarding_settings` is still in the
schema but read by nothing since BOL/POD forwarding was removed.)

**`samsara_settings` is read by two processes.** Settings → Samsara is the
single home for the Samsara connection (API key, base URL, enabled), the
safety-event switches and missing-video recovery; the separate
`samsara-integration` poller reads the same row over the shared database and
picks up a change within a minute, so replacing the API key or moving the
recovery delay needs no redeploy. Two consequences worth knowing:

- The key cannot use `lib/security/facebookCrypto` — the poller holds neither
  `FACEBOOK_TOKEN_ENCRYPTION_KEY` nor `JWT_SECRET`. It uses the same AES-256-GCM
  envelope with a key derived from a secret both services already hold; see
  `lib/security/sharedIntegrationCrypto.js` for exactly what, why, and what it
  does not protect. `api_key_fingerprint` records which key material wrote a
  value, so a reader that cannot open one falls back to its environment variable
  and says so rather than losing Samsara.
- Every value falls back to the environment **per value**, so the Samsara key
  currently deployed keeps working with nothing entered and nothing migrated.
  A save that does not include a key leaves the stored one alone.

---
