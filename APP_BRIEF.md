# APP BRIEF — Wenze Trucking Operations Hub (`bot-backend`)

**This is the central brief for this application. Read it before any task, then
verify the specific parts you touch against the current source.** It is written
so an AI agent can build an accurate mental model in one read. It is deliberately
not exhaustive: it explains *what exists, why, and what must not break*, and
points at the code that holds the detail.

**This file holds what is worth reading every time**: the purpose, the
deployment topology, who uses it, the "must not break" list (§9), the testing
expectations and the file map. **The per-area sections (§4-§8, §10) are in
`docs/brief/`** — indexed below, numbering unchanged.

Companion documents: `CLAUDE.md` (mandatory working rules and per-feature
invariants — read it too), `README.md` (setup/endpoint reference),
`docs/` (deep dives, database reference, archived-feature records).

*Every claim below was verified against the code on **2026-09-07**. If you are
reading this much later, treat the specifics as likely-but-unconfirmed and
re-check what your task depends on — then update the date when you do.*

**How to read it:** §1–§3 (purpose, topology, users) and **§9 (what must not
break)** are worth reading every time — they are short and they are where the
expensive mistakes live, and they are all in this file. Then open the
`docs/brief/` part covering your task. §10 lists the traps, retired features
and stale docs; §12 is the file map.

---

## ⚠️ PERMANENT RULE — This brief is a living document

**Keeping this brief true is part of every task, not a separate chore.**
**"This brief" means this file AND `docs/brief/*` — they are one document, split
only because it outgrew the repository's 500-line file limit.**

1. **Before changing anything**, read the relevant sections here, then verify
   them against the current code. This brief can drift; the source is the truth.
   If you find drift, fix the brief as part of your task.
2. **After completing any** feature, bug fix, adjustment, removal, behavioral
   change, integration change, workflow change, permission change, or schema
   change — **re-read this brief** and ask: *does it still describe the
   application accurately?*
3. **If your work changed anything described here, update that part in the same
   task.** If you introduced an important behavior, rule, dependency,
   integration, exception, or decision, add it where it belongs. If something
   described here was removed or is no longer true, correct or delete it.
4. **A task is NOT complete while this brief says one thing and the application
   does another.** Treat a stale brief exactly like a failing test.
5. **Keep it useful.** Do not add minor implementation details, line numbers,
   function signatures, or anything that will rot without adding understanding.
   Add a fact here only if a future agent would make a mistake without it.

The same applies to the per-feature invariants in `CLAUDE.md` — if you change a
behavior it guards, update it there too.

---
## 1. App purpose

A **trucking operations and driver-communication platform** for **Wenze
Investments**, a US trucking company. It is the company's internal operations
hub, and almost everything it does reduces to one of two actions:

- **send/receive Telegram messages to and from driver and staff groups**, or
- **read/write the shared PostgreSQL database.**

Follow those two threads and you will find any feature.

Business problems it solves:

- Communicate with drivers at scale, in their own language (EN/RU/UZ), through
  the Telegram groups they already live in.
- Give dispatch real-time truck location, load and ETA information (the admin
  Live Locations map and `/location`; loads come from the Dispatcher Board and
  Datatruck).
- Automate recurring operations work: bonuses, home-time, birthday wishes,
  and the truck hand-over / return photos as a PDF to one person (Truck
  Photos, November 2026 — `docs/architecture/truck-photo-reports.md`).
  (BOL/POD document forwarding, everything fuel — stop reminders, the risk
  watch, the Fuel Monitor — the dispatcher ETA updates with `/update`,
  `/status`, `/load` and the pinned-load reading, and the Finance Monitor
  (money codes) were removed in October 2026:
  `docs/architecture/retired-bol-pod.md`, `docs/architecture/retired-fuel.md`,
  `docs/architecture/retired-dispatch-eta.md`,
  `docs/architecture/retired-finance-monitor.md`.)
- Capture and convert recruiting leads (Facebook/Meta) and measure
  recruiter performance.

---
## 2. Deployment topology and processes

Production runs on a Hostinger VPS under Coolify, built from the root
`Dockerfile` (`docs/deployment/hostinger-coolify.md`); it was on Render until
October 2026. The old `render.yaml` was deleted in the hidden-functions audit
(it is in git history): applied again it would start a second copy of the bot
and of the leads worker beside Coolify, on the same tokens.

| Service | Repo | What it is |
|---|---|---|
| `driver-feedback-bot` | this repo | `index.js` — the whole Node app: Telegram bot + Express API + admin SPA + all background jobs |
| `facebook-leads-engine` | this repo (`leads-bot/`) | Python FastAPI lead worker. In the main deployment `index.js` **spawns it as a child process**; it can also run standalone |
| `recruiter-assistant` | this repo (`recruiter-assistant/`) | Python worker (Telethon + the Anthropic SDK) logged in as the **owner's own Telegram account** (not a bot), reading third-party recruiter chats and drafting answers. `index.js` spawns it only while Settings → Recruiter Assistant is not Off; in "Shadow" it only drafts, in "Ask me first" it sends a draft only after the owner's ✅ on it, in "Auto" it sends by itself what it is sure enough of and asks ✅ for the rest. `docs/architecture/recruiter-assistant.md` |
| Samsara safety poller | **separate repo** `Khomurod/samsara-integration`, deployed on **Render's free plan** (`samsara-integration.onrender.com`) | Polls Samsara safety events → dashcam alerts to Telegram. **A free Render web service sleeps after 15 minutes without a request, and asleep it polls nothing**: it needs an external ping to its own `/health` every ~10 minutes (its README), or a host that does not sleep. On 2 November 2026 it was found asleep, which is what the hub's `samsara_safety_pipeline` line reads as down |
| Dispatcher Board | **not a service of ours** — since November 2026 the board service `board.wenzellc.com/api/public/v1/board` (key `DISPATCH_BOARD_API_KEY` in Settings → Secrets, sent in a header; fleet read from the truck's suffix — `docs/architecture/dispatcher-board.md`); before that an external Google Apps Script web app over the dispatchers' spreadsheet | Read-only, polled. **Read for Home Time's home-in / home-out** (a dispatcher's `HOME` opens a home stay, the truck back in the pool closes it) **and, since 29 October 2026, as the source of truth the Board ↔ Bitrix check compares Bitrix24 with** (`docs/architecture/board-bitrix-check.md`); Wenze stays the authority on who a person is and whether they are home. Read only while Settings → Dispatcher Board's switch is on and a connection exists: the `DISPATCH_BOARD_API_KEY` secret (the board service, https only) or, failing that, the old Apps Script address and token saved there |

They cooperate in **two different ways** — do not confuse them:

- **Node hub ↔ Samsara service: shared PostgreSQL only.** Same `DATABASE_URL`,
  no in-process link and no HTTP link between them. The Samsara service reads
  `groups` for driver-group routing — including
  `groups.samsara_driver_alerts_enabled`, the per-driver switch on Driver
  Groups that stops alerts being posted into that one driver's group and
  nothing else (`docs/architecture/samsara-driver-group-alerts.md`) — the
  safety-event video/music settings and
  the `samsara_settings` row this repo manages, and writes
  `safety_event_video_jobs` and `samsara_video_recovery_jobs`.
  **That table IS the configuration channel.** Settings → Samsara is where the
  Samsara API key, missing-video recovery and its delays are set; the poller
  picks them up within a minute. Do not add an HTTP link between the two
  services to exchange settings — the shared database already solves it, and a
  second channel is a second thing to get out of step.
- **Node hub ↔ Python leads worker: internal HTTP only.** The worker has **no
  database access whatsoever** — no Postgres driver in
  `leads-bot/requirements.txt`, and its code never reads `DATABASE_URL` (the
  variable reaches it only because the child inherits the hub's environment).
  It calls the hub at `LOCAL_API_BASE_URL` with
  `LEADS_INTERNAL_SHARED_SECRET`, and the hub proxies `/webhook` + `/rc-webhook`
  to it. **All lead persistence happens on the Node side.**
- **Node hub ↔ Recruiter Assistant worker: internal HTTP only, too** —
  `/api/internal/recruiter-assistant/*`, accepted only from the loopback
  address with the token the hub generated for the child it spawned. The
  worker has no database access and gets a **minimal environment** (its own
  `RA_*` values), never the hub's `process.env`.

Hard constraints of this deployment:

- **Memory-conscious.** The Node process runs with `--max-old-space-size=1024`
  on the 8 GB VPS (it was 256 on Render's 512MB instance), `MALLOC_ARENA_MAX=2`,
  and a Postgres pool of `max=5`.
  Avoid buffering large files, unbounded caches, and new always-on intervals.
  `services/memoryWatchdog.js` can log pressure but is **off unless
  `MEMORY_WATCHDOG_ENABLED='true'`**.
- **The Samsara poller was moved out of this process on purpose** — it caused
  OOM kills. **Do not re-add it here.** The live-GPS lookup that remains in this
  app is a different, much smaller thing and must keep working. See
  `docs/architecture/samsara-separation.md`.
- **All Telegram traffic is pinned to IPv4** via `services/telegramAgent.js`.
  The host's IPv6 path to `api.telegram.org` black-holes multi-packet upload
  bodies. **Do not remove that agent.**
- The Python children are supervised with exponential-backoff restart and a
  **circuit breaker** (5 crashes in 3 minutes → stop restarting; exit code 78 =
  permanent config error, never restarted), shared in
  `services/process/childProcess.js`. The Recruiter Assistant's supervisor
  retries a stopped worker only when its settings are saved again.
- `main` auto-deploys (Coolify on the VPS). A push opens and merges nothing by itself —
  the agent opens the PR, the repository owner merges it — but the owner may
  merge at any moment, so **review the complete diff BEFORE pushing**
  (`CLAUDE.md`).

### The Telegram bots

| Bot | Token env | Role | Owner |
|---|---|---|---|
| Wenze Support / feedback bot | `BOT_TOKEN` | Main bot: feedback, broadcasts, dispatch commands, home time, bonuses, creator panel | this repo, `bot/` |
| Wenze lead bot | `TELEGRAM_BOT_TOKEN` | Facebook leads, auto-SMS, RingCentral replies; in the leads group and, for a linked recruiter, also privately (`docs/architecture/leads-bot-private-chat.md`) | `leads-bot/` + `services/leadsTelegramClient.js` |
| Samsara notification bot | `SAMSARA_BOT_TOKEN` (in the other repo) | Dashcam safety alerts | `samsara-integration` |

- **Only long-polling must be exclusive** — a token may be *sent* on from
  anywhere, but only one process may `getUpdates` it. Two pollers on one token
  produce a permanent Telegram 409 conflict loop, so
  `assertDistinctTelegramPollingTokens()` in `index.js` refuses to boot if
  `BOT_TOKEN === TELEGRAM_BOT_TOKEN`.
- Consequently: the **Python worker polls** `TELEGRAM_BOT_TOKEN` while Node only
  *sends* on it (`services/leadsTelegramClient.js`), and the **Samsara service
  sends** on the hub's `BOT_TOKEN` (to post into driver groups) while only the
  hub polls it. Both are safe; adding a second poller anywhere is not.

---
## 3. Main users

| User type | How they use it |
|---|---|
| **Drivers** | Their Telegram driver group is the whole interface: answer surveys, post `Status: Home/Ready/Rolling`, request home time, receive broadcasts and bonuses. Also anonymous feedback in the bot's private chat. |
| **Dispatchers** | `/location` inside driver groups (the live truck position); the Live Locations map; keep the Dispatcher Board current, which Home Time reads. (`/load`, `/status`, `/update` and the automatic ETA updates were removed on 2026-10-23.) |
| **Fleet managers** | Photograph a truck at hand-over and return in the driver's group and write `outbound` / `inbound`; the PDF goes privately to the one person set in Settings → Truck Photos, and the bot answers in the group only with a 👍. |
| **Admins / office staff** | The admin SPA at `/admin`: broadcasts, surveys, groups, leads, live map, home time, mileage bonuses, recruiter KPIs, settings. |
| **Accounting** | Mileage-bonus Paid/Rejected buttons in Telegram (allow-listed accounting users — see §5). |
| **Recruiters** | Measured, not users: RingCentral call logs feed KPIs and the public `/recruiters` leaderboard. |
| **The owner ("creator")** | A Telegram-only messaging panel in the bot's private chat, gated on one numeric user ID (`CREATOR_USER_ID` in `bot/creatorMessageManager.js`). Also **steers Wenze from the notifications group**: it asks one plain question per open finding it could fix but has not been permitted to, and a reply — *yes*, *no* and why, or *later* — applies, closes or postpones it, and a "no" is remembered so the same situation is not asked about again. Only accounts on the `control_operators` allow-list are obeyed. |

---
## The rest of the brief

The sections below moved into `docs/brief/` when this file passed the
repository's 500-line limit. **Nothing was dropped** — the numbering is
unchanged, so a reference to "§7" still means the same section.

| Section | Read it when |
|---|---|
| [§4. Features and workflows](docs/brief/features.md) | You are touching any feature: driver comms, dispatch, payroll-adjacent flows, the Groups page, the presenter remote, the Gross Grand Prix displays |
| [§4b. Home time](docs/brief/home-time.md) | You are touching home time: the home/road state machine, the three manager notices, request detection, automatic return-to-road detection, the cycle invariant |
| [§4c. Recruiting and leads](docs/brief/recruiting.md) | The Facebook lead chain, whose number texts a candidate, after-hours answering, Teach Wenze, Customer Inquiries, recruiter KPIs, Safety's hire decisions posted from the recruiting group |
| [§4a. The system checking itself, and the AI that helps](docs/brief/self-checking-and-ai.md) | Operational findings, tiered corrections, the audit trail, Monitoring → Logs (every Bitrix change: who, what, why) |
| [§4b. The AI routing layer, and what AI is allowed to decide](docs/brief/ai-gateway.md) | The provider roster, per-responsibility switches, what a model may and may not say |
| [§4c. The AI provider terms watcher](docs/brief/ai-terms-watcher.md) | You are touching the provider terms watcher: its schedule, its diffing, or what may pause a provider |
| [§5. Permissions and access rules](docs/brief/permissions.md) | Auth, roles, permissions, or any route that is *not* behind the admin JWT |
| [§6. Integrations and configuration](docs/brief/integrations.md) | Telegram, Datatruck, Samsara/ELD, Google Maps, Meta, RingCentral, Bitrix, the AI providers, or where a setting lives |
| [§7. Automatic and background behavior](docs/brief/background-jobs.md) | Anything on a timer, browser polling, or an idempotency ledger |
| [§7b. The database transfer budget, and economy mode](docs/brief/database-transfer.md) | The transfer meter and its warnings, what spends the allowance, or a background job that is not running / running every 4 hours — it may be economy mode (`ECONOMY_MODE_UNTIL`) |
| [§7a. The rules every background job obeys](docs/brief/background-job-rules.md) | Whether a worker actually ran, the shared fleet snapshot, data retention, and why nothing is heard until a notification destination is set |
| [§8. Data model and cross-feature relationships](docs/brief/data-model.md) | Schema, migrations, `groups`, or what else a table change touches |
| [§9a. Code-structure rules](docs/brief/code-structure.md) | The 500-line cap, `lint:undef` / `lint:imports`, the façade rule, one-way dependencies |
| [§9. Decisions and behavior that must be preserved](docs/brief/invariants.md) | Before changing anything that looks load-bearing — the invariants, each with the test that guards it |
| [§10. Known limitations, retired features and intentional exceptions](docs/brief/limitations.md) | Something looks wrong, missing or stale — check here before "fixing" it |
| [§11. Testing and operational expectations](docs/brief/testing.md) | Which commands to run, the verified test baseline, the test endpoints, the operational safety rules |

---

## 9. Decisions and behavior that must be preserved

**Moved to [`docs/brief/invariants.md`](docs/brief/invariants.md)** — the
highest-consequence invariants, each with the test that guards it. Part of this
brief, split out when this file reached the 500-line limit with no room left to
record another one. The section number is unchanged: a reference to "§9" still
means the same list.

The full per-feature rules live in `docs/architecture/*.md`; `CLAUDE.md` links
to them and holds the repository-wide working rules.

---
## 11. Testing and operational expectations

**Moved to [`docs/brief/testing.md`](docs/brief/testing.md)** — the commands,
the verified test baseline, the test endpoints and the operational safety rules.
Part of this brief, split out for the same reason §9a was: a section that grows
by a number on every stage does not belong in the file everything else fits in.

---
## 12. Where to look next

| Need | Go to |
|---|---|
| Config, defaults, feature flags | `config/config.js` — read this first |
| Process orchestration, job startup, shutdown | `index.js` |
| HTTP mounting order and route inventory | `server/api.js` |
| Auth and permission middleware | `server/middleware/auth.js` |
| A feature's HTTP surface | `server/routes/<feature>Routes.js` |
| Business logic | `services/` — one concern per file, packages for large features |
| Queries | `database/<feature>.js` (`db.js` is only the re-export seam) |
| Schema (authoritative) | `database/baseline/*.sql` (source) → `database/schema.sql` (generated); new work in `database/migrations/` |
| Admin UI | `admin/src/App.jsx`, `admin/src/pages/`, `admin/src/api/`; the look: `admin/src/styles/` (tokens in `01-design-system.css`) and `admin/src/components/ui/` |
| Telegram handlers and send helpers | `bot/bot.js` (order!), `bot/handlers/`, `bot/senders.js` |
| Any brief section not in this file | `docs/brief/` (see the index above) |
| How to work in this repo (rules, safety, testing) | `CLAUDE.md` |
| The implementation workflow | `.claude/skills/implement/SKILL.md` (`/implement`) |
| Route Control's removal (October 2026) | `docs/architecture/retired-route-control.md` |
| The driver-raise review's removal, and the Dispatcher Board's identity checks (October 2026) | `docs/architecture/retired-driver-raise.md`, `docs/architecture/dispatcher-board.md` |
| BOL/POD document forwarding's removal (October 2026), and the tables it left | `docs/architecture/retired-bol-pod.md` |
| Everything fuel's removal (October 2026): stop reminders, the risk watch, the readings, the ELD-freshness health line, and the tables they left | `docs/architecture/retired-fuel.md` |
| The dispatcher ETA updates, `/update`, `/status`, `/load` and the pinned-load reading's removal (October 2026), what stayed (`/location`, Live Locations' ETA), and the tables they left | `docs/architecture/retired-dispatch-eta.md` |
| The Finance Monitor's removal (October 2026): money-code capture, its AI reading, the attachment reader, the weekly report, the Finance page and Settings → Finance; the Telegram file download that moved for Safety Approvals; the money-code tables it left | `docs/architecture/retired-finance-monitor.md` |
| Whose number texts a lead, WHICH message they send, and the RingCentral/TCR prerequisites | `docs/architecture/recruiter-sms-sender.md` |
| Reading a tagged lead's CDL photo into Bitrix (the providers the owner chose, the field mapping, no value ever kept in Wenze) | `docs/architecture/hiring-cdl-reading.md` |
| Reporting Facebook leads' Bitrix hiring stages to Meta, and its credentials page (Settings → Facebook ↔ Bitrix: enter, test, save, ON/OFF) | `docs/brief/recruiting.md`, `docs/architecture/meta-crm-settings.md` |
| Dispatcher Board ↔ Bitrix24: 15-minute comparison; dynamically validated schema; status sync off / dry-run / guarded live; every non-automatic difference asked one at a time (Settings → Dispatcher Board) | `docs/architecture/board-bitrix-check.md` |
| The Gross Grand Prix displays (`/dispatch`, `/dispatchteam`): the Datatruck read budget, and what a public page may show | `docs/architecture/gross-race.md` |
| Samsara safety events on those screens: the secret screen link, the road clip, the example page `/dispatch/examplesam` | `docs/architecture/gross-race-safety-events.md` |
| Samsara settings (the shared `samsara_settings` row, the shared-secret envelope for its API key) and missing-video recovery | `docs/architecture/samsara-settings-and-video-recovery.md` |
| Every place a Samsara alert is posted, and the per-driver switch for the driver's own group (Driver Groups → driver details) | `docs/architecture/samsara-driver-group-alerts.md` |
| Where the deployment's settings live (Settings → Secrets, since November 2026): two values in Coolify, everything else encrypted in the app; the boot read; rollback | `docs/architecture/app-secrets.md` |
| Database: authoritative schema + migration rules | `database/baseline/`, `database/migrations/`, `docs/database/` |
| Moving the database to another server | `docs/database/README.md` → the manual `Copy database` workflow (`scripts/copy-database.sh`) |
| What was removed and why | `docs/ARCHIVED_FEATURES.md`, `docs/architecture/retired-*.md`, `docs/architecture/samsara-separation.md` |
| Clearing a removed feature's leftover tables and roles | Settings → Retired Leftovers; `database/retiredLeftovers.js` |
| Deployment checks | `docs/deployment/pre-deploy-checklist.md`, `docs/deployment/hostinger-coolify.md`, `Dockerfile` |

### Working conventions

CommonJS, one concern per service file, `console.*` with a structured prefix
(`[API]`, `[BOT]`, `[DB]`, `[SCHEDULER]`, `[LEFTOVERS]`, …), additive SQL only, and
a test in `tests/` for whatever you changed. Match the surrounding code.
**When in doubt about production impact, stop and ask rather than guessing** —
and if a behavior is genuinely ambiguous, say so instead of inventing it.
