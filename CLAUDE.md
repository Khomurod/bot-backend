# CLAUDE.md

Working rules for AI-assisted development (Claude Code and similar agents) in
this repository. This file is **how to work here**. It is deliberately short —
what the application *is* lives in the App Brief, and deep per-feature rules live
in the specialized docs linked at the bottom.

# Start with the App Brief

**[`APP_BRIEF.md`](APP_BRIEF.md) is the central brief for this application — read
it before any task.** Its per-area sections live in
[`docs/brief/`](docs/brief/) and are part of the same document. It covers what the app is for, who uses it, the features
and workflows, permissions, integrations, background jobs, cross-feature
dependencies, and the decisions that must not be broken.

**The brief is a living document.** After completing any meaningful change —
feature, fix, removal, behavioral/integration/workflow/permission/schema change —
re-read it and update whatever your work made untrue, **as part of the same
task**. A task is not complete while the brief and the application disagree. The
maintenance rule is stated in full at the top of `APP_BRIEF.md`.

# The implementation workflow

For any real change to how the application behaves, follow
[`.claude/skills/implement/SKILL.md`](.claude/skills/implement/SKILL.md) —
understand → investigate → implement → test → self-review → verify →
documentation → report. Invoke it with `/implement <what you want to be true>`.
That skill owns the universal process; this file owns the repository-specific
rules it has to obey.

# Orientation and optional tools

**The current source code is the truth.** Every document in this repository,
including this one and the App Brief, can lag behind the code. Verify important
conclusions against the source before you rely on them.

To orient yourself in a task, use whatever is actually available to you:
`APP_BRIEF.md`, the current source, repository search and navigation, the
specialized docs below, the tests, and `git log` / `git diff` where history is
relevant. **That is always sufficient to work here.** No task in this repository
requires a machine-specific or local-only service to begin.

Optional accelerators — use them when they are present and the task is big
enough to benefit, and never let their absence block or delay work:

- **codebase-memory-mcp** — architecture, orientation and impact analysis
  (`get_architecture`, `search_graph`, `trace_path`, `get_code_snippet`). It is
  an **optional accelerator, not a prerequisite.** If it is connected and the
  task is substantial (cross-cutting change, unfamiliar feature, impact
  analysis), consult it first, then **confirm what it told you against the
  current source** — its index may be stale or incomplete. If it is not
  available, proceed normally with the sources above; there is no need to warn
  the user about its absence during ordinary work. Update or re-index it after
  meaningful architectural change **only when it is actually available**.
- **Context7** — current public library and API documentation only. Never send
  private source code, passwords, tokens, `.env` values, or company information
  to it.
- **Gitleaks** — read-only secret checks: `gitleaks dir . --redact`. Report the
  file name, line number and finding type only; never print a discovered value,
  and never let it rewrite files.

**Never claim you used a tool you did not actually call successfully.**

# Safety Rules

- Never expose production credentials (Telegram bot tokens, Google API keys,
  database URLs, ELD/RingCentral/Facebook secrets) in code, logs, commits, or
  chat output.
- Since November 2026 the deployment's settings live in the app, encrypted
  (Settings → System → Secrets); Coolify holds only `DATABASE_URL` and
  `INTEGRATION_SECRET_KEY`. A new setting is uploaded there, not added to
  Coolify, and no code path may return, log or audit a stored value. Read
  [`docs/architecture/app-secrets.md`](docs/architecture/app-secrets.md) before
  touching `config/appSecrets*`, `lib/appSecrets/` or the boot order.
- Never make destructive database changes without explicit approval and a
  backup. Schema changes must be additive and idempotent. The database is
  managed by the migration system in `database/migrate/`:
  `initializeDatabase()` applies the baseline `database/schema.sql` (GENERATED
  from `database/baseline/*.sql` via `npm run build:schema`; runs verbatim on
  every boot) and then any pending, run-once forward migrations in
  `database/migrations/` (tracked in the `schema_migrations` ledger). Put NEW
  changes in a forward migration (`npm run migrate:new -- <name>`); do not
  hand-edit `database/schema.sql`. See `docs/database/migration-notes.md`.
- Never point a local process at production tokens or the production database —
  `node index.js` with production env polls the production bot and sends real
  messages to real drivers.
- Run the relevant tests before claiming success, and report exact results
  (command, pass/fail counts). Do not claim a test passed unless it was run.
- Do not merge without reviewing the final diff.
  **Repository-specific caution:** a push here opens and merges nothing by
  itself — `.github/workflows/` holds `ci.yml` and the manual-only
  `copy-database.yml`, so the agent opens the PR
  and the repository owner merges it (29 minutes to 8 hours later, on PRs
  #161–#163). The push is still the point of no return, because **`main`
  auto-deploys (Coolify on the Hostinger VPS)** and the owner may merge at any moment without asking
  for a second look. **Review the complete diff BEFORE pushing.**

# Testing expectations

```
node --test --test-concurrency=1 tests/*.test.js   # bash glob (PowerShell does not expand it)
npm test                                           # gates + Node suite + Python leads tests
npm run build --prefix admin                       # admin production build
npm test --prefix admin                            # admin component tests
npm run lint:undef                                 # undefined identifiers (the check a build is NOT)
npm run lint:imports                               # an import naming a missing export
npm run lint:filesize                              # 500-line limit
npm run build:schema:check                         # schema.sql in sync with baseline/
```

- **A green build is not a scope check.** A module split once left 26
  identifiers behind in files that no longer imported them — including
  `getDaysUntilBirthday` on the Driver Groups page and `activeRun` in the
  mileage-bonus scheduler — and `vite build` passed every time, because a
  bundler treats an unresolved module-scope name as a global and defers the
  failure to runtime. `lint:undef` (only bug-finding ESLint rules: `no-undef`,
  `no-const-assign` and a few of the same shape) and `lint:imports` (a declared
  name whose module does not export it) are the two checks that catch that
  class. Both run in `npm test` and in CI. **After splitting or moving a
  module, run them** — they take seconds and they are the difference between a
  refactor and an outage.

- **The Node suite passes clean with no secrets and no database**, so **any
  failure is a real failure.** There is no "expected failures in a bare
  environment" allowance — do not dismiss one that way. (If you see mass
  failures, check that `npm install` has run; a bare clone dies at
  `require('dotenv')`.) The verified baseline is recorded in `docs/brief/testing.md` (§11 of the brief).
- **`*Pg.test.js` need `TEST_DATABASE_URL` and SKIP without it — a skipped test
  is not a passing test.** Say so plainly rather than folding skips into a green
  summary. The harness (`tests/helpers/pgHarness.js`) creates a throwaway
  **database** per test (not a schema — `schema.sql` guards look up constraints
  by name with no schema filter) and applies the real, complete `schema.sql`. The
  database must be **UTF8** (`TEMPLATE template0`), because `schema.sql` contains
  box-drawing characters in comments.
- **CI** (`.github/workflows/ci.yml`) runs static checks + the admin build, the
  Node unit suite with no application env at all, and the PostgreSQL integration
  suite against a real Postgres 16 container. **Both test jobs fail on ANY skip.**
- Prefer the test endpoints over real sends when validating manually (see
  `docs/brief/testing.md`).

# Maintainability

## Maximum source-file size

- No hand-written source-code or test-code file may exceed **500 physical lines**.
- This is a hard maximum, not a target.
- Begin splitting a file before it reaches approximately 400 lines.
- Split by cohesive responsibility and domain boundary, not arbitrary line
  ranges.
- Do not evade the limit through minification, compressed formatting, multiple
  statements per line, generated-looking code, or moving giant functions into
  another catch-all file.
- New and modified files must comply before work is considered complete.
- When touching an existing file over 500 lines, reduce it below the limit as
  part of that work, or explicitly stop and report why a separate approved
  refactor is required.
- Generated files, vendored dependencies, package-lock files, build output, and
  machine-generated artifacts are excluded.
- Database schema snapshots or generated migrations may be excluded only when
  splitting them would break their tooling.
- Prefer a small compatibility façade plus focused internal modules when an
  existing import path must be preserved. `database/homeTime.js` →
  `database/homeTime/*` is the reference example. The same idea applies to a
  static page: `server/public/remote.html` is a document plus `remote.css`,
  `remote-mqtt.js` and `remote-app.js`, and `server/presentation/index.html` a
  document plus a stylesheet and three scripts — both served through an
  explicit route allow-list, never `express.static`.
- A façade must be composition or re-export ONLY. When a spread
  (`...module`) would widen the public surface with internals, list the keys
  explicitly and say why in the file's header — `database/ringcentral.js` does
  this to keep four helpers private.
- Reformatting to pack more code onto fewer lines is not a fix. A file of 285
  physical lines that is ~679 lines at normal density is over the limit in
  substance. `admin/src/index.css` was split into twelve ordered partials and
  the emitted stylesheet verified byte-identical, rather than compacted to
  satisfy the counter.

### Checking the limit

```
npm run lint:filesize        # enforce: fails on ANY file over the limit
npm run lint:filesize:list   # list every file over the limit (same scan, report only)
```

**Coverage now includes `.css`, `.html`, `.md`, `.sql`, `.yml` and `.yaml`**,
not just `.js/.jsx/.mjs/.cjs/.ts/.tsx/.py`. Excluding the first three had let a
2 500-line stylesheet, a 1 320-line page with its CSS and JS inlined, and an
1 140-line brief grow past every other rule in the repository; all three split
cleanly. SQL and YAML followed because `database/baseline/*.sql` and
`.github/workflows/*.yml` are hand-written and read by people, and the largest
baseline segment was already within 25 lines of the limit. The generated
`database/schema.sql` is excluded **by name** — not by leaving `.sql` out of
scope, which is what had made the exclusion comment's claim that "the segments
it is assembled from ARE checked" untrue. `.json` stays out: every JSON file
over the limit is a lockfile, and a JSON object cannot be given a façade.

**There is no baseline and no exemption list.** Every hand-written source, test
and config file in the repository is at or under 500 lines, so the rule is
literally true and a new violation cannot be waved through by editing a JSON
file. `scripts/fileSizeBaseline.json` is gone;
`tests/checkFileSize.test.js` asserts it stays gone.

The scanner walks from the repository ROOT and skips only what is provably not
hand-written (installed dependencies, build output, caches, minified or
generated files). It is a deny-list, not an allow-list: an earlier version
walked a hard-coded list of INCLUDED directories and silently missed whole
areas as the tree grew — first `leads-bot/` and its Python, then
`admin/vite.config.js` and its siblings one level above `admin/src`. Inverting
the default means a new directory of hand-written code is covered the moment it
is created.

`tests/checkFileSize.test.js` covers the scanner itself: the limit's exact
boundary, line counting against `wc -l`, each excluded category, and — the
sentinel — that the repository has no file over the limit.

## Module design

- Modules must have one clear primary responsibility.
- Circular dependencies are prohibited. Dependencies flow one way:
  routes/controllers → service façade/orchestrators → focused domain services →
  database and external integrations → pure helpers/constants.
- Business logic does not belong in route/controller files.
- Separate pure logic from I/O when practical — prefer pure functions for
  formatting, normalization, and decisions (tracking, deviation, completion,
  error/status construction), and keep database writes and Telegram calls in
  explicit orchestration functions.
- Shared logic must be extracted, never copied.
- Shared mutable state must have one clearly documented owner.
- Avoid "utils.js" dumping grounds and modules that exist only to re-export a
  single trivial function.
- **Pure helpers and constants live in `lib/`, the layer BELOW the database.**
  Anything with no I/O and no mutable state that more than one layer needs
  belongs there, in a domain subdirectory — see [`lib/README.md`](lib/README.md)
  for the charter and the rule for adding to it. Nine such modules used to sit
  in `services/`, a layer above the database, which forced nineteen
  `database/**` modules to depend upward. `database/**` now depends on nothing
  above it.
- Tests must be reorganized when they become oversized, rather than consolidated
  into giant files.

# Per-feature invariants — read before touching these areas

Each of these features carries hard invariants that were written after a
production incident or a near miss. **Read the linked document before changing
that area**, and run the tests it names.

| Area | Read first |
|---|---|
| Route Control's removal, and the tables it left | [`docs/architecture/retired-route-control.md`](docs/architecture/retired-route-control.md) |
| BOL/POD document forwarding's removal, the tables it left, and the shared Datatruck client that stayed | [`docs/architecture/retired-bol-pod.md`](docs/architecture/retired-bol-pod.md) |
| Fuel's removal (stop reminders, the risk watch, the readings, the Fuel Monitor), the ELD-freshness health line that went with it, the Samsara request that stayed, and the tables it left | [`docs/architecture/retired-fuel.md`](docs/architecture/retired-fuel.md) |
| Which recruiter's number texts a lead, which MESSAGE they send, the E.164 `from` rule, per-recruiter RingCentral credentials, inbound-SMS subscriptions | [`docs/architecture/recruiter-sms-sender.md`](docs/architecture/recruiter-sms-sender.md) |
| The leads bot in a recruiter's private chat: the group keeps everything, only someone who pressed Start is linked (one account per recruiter), whose NUMBER decides what is copied, a copy is a link and never a second mirror row, a private answer is shown in the group, and an unlinked chat cannot send | [`docs/architecture/leads-bot-private-chat.md`](docs/architecture/leads-bot-private-chat.md) |
| The Dispatcher Board feed, which Home Time reads for home-in / home-out (and nothing else since October 2026), fleet types, and why a truck number alone is not unique | [`docs/architecture/dispatcher-board.md`](docs/architecture/dispatcher-board.md) |
| The Gross Grand Prix displays: why the Datatruck token never reaches the page, what Datatruck may be asked and how often, which names may be public | [`docs/architecture/gross-race.md`](docs/architecture/gross-race.md) |
| Samsara safety events on those screens: only a screen opened with the secret link gets a driver's video, name and place (404 otherwise; the key hashed, its copy encrypted only under INTEGRATION_SECRET_KEY, never logged), the road camera only, the clip looked up with GET only (never a retrieval request, that is samsara-integration's), downloaded once and served with a token, never Samsara's address; shown only once the clip is here, once per tab (Communications → Display's "show it again" once per order), never over the 4 PM celebration; `/dispatch/examplesam` the one non-410 path under `/dispatch/`, PUBLIC by the owner's choice (11 December 2026: the newest real event to anyone with the link; its answer held 30 s) | [`docs/architecture/gross-race-safety-events.md`](docs/architecture/gross-race-safety-events.md) |
| Fleet type, `(fleet_type, unit_number, truck_owner, seat)` (the owner after a board number is part of the truck), the truck's fleet beside the driver's type, team seats, and the two driver-type vocabularies | [`docs/architecture/fleet-type-and-unit-identity.md`](docs/architecture/fleet-type-and-unit-identity.md) |
| Which Telegram account belongs to which driver, one human per account, and why a username is never evidence | [`docs/architecture/telegram-identity.md`](docs/architecture/telegram-identity.md) |
| The driver-raise review's removal, and the dispatch-team and raise tables it left | [`docs/architecture/retired-driver-raise.md`](docs/architecture/retired-driver-raise.md) |
| Whether a driver is actually home, what closes a cycle, why a request is never evidence, and why a visit home or a road gap under 12 hours does not count (folded / reopened, never once the bonus is decided; days are 24-hour periods everywhere) | [`docs/architecture/home-time-evidence.md`](docs/architecture/home-time-evidence.md) |
| Home-time violation alerts to accounting: since 11 November 2026 Wenze decides from its own home/road record (the Bitrix script is gone), a flap is no stay and a few hours on the road between two stays is no trip, drivers' own rules, no backlog, exactly once per violation per home stay, the pipeline-33 card moved by Wenze, and who may press Charged / Not charging | [`docs/architecture/home-time-violation-alerts.md`](docs/architecture/home-time-violation-alerts.md) |
| Employee birthday cards: one card per employee in the owner's template, the owner's fixed caption (never a model's), the Telegram tag, Birthdays → Employees, and why a Telegram suggestion never overwrites a person | [`docs/architecture/employee-birthday-cards.md`](docs/architecture/employee-birthday-cards.md) |
| Samsara settings, the shared-secret envelope for its API key, missing-video recovery | [`docs/architecture/samsara-settings-and-video-recovery.md`](docs/architecture/samsara-settings-and-video-recovery.md) |
| The deployment's settings stored in the app (Settings → Secrets): only `DATABASE_URL` and `INTEGRATION_SECRET_KEY` in Coolify, encrypted only under `INTEGRATION_SECRET_KEY`, never a value returned or logged, super admins only, versions and the Coolify rollback switches, the boot read before `config/config.js` | [`docs/architecture/app-secrets.md`](docs/architecture/app-secrets.md) |
| Every place a Samsara alert is posted, and the per-driver switch that stops the copy in one driver's own group — default ON, OFF touches nothing else, never guessed when unreadable | [`docs/architecture/samsara-driver-group-alerts.md`](docs/architecture/samsara-driver-group-alerts.md) |
| The Bitrix assignee lookup, recruiter↔Bitrix mapping, Bitrix connection settings | [`docs/architecture/recruiter-sms-bitrix.md`](docs/architecture/recruiter-sms-bitrix.md) |
| Dispatcher Board ↔ Bitrix24: the Board is the source of truth; status sync is separately off/dry-run/guarded-live; schema candidates need aggregate proof and two matching reads (structural/count drift may need approval); a Bitrix stage is its `STATUS_ID`, never `crm.status.list`'s row `ID`; fuzzy names never justify a write; nothing is decided from an incomplete read; each question's advice and buttons — fixes built by rules, a model only chooses, a tap writes after a fresh read, only the allowed people are obeyed | [`docs/architecture/board-bitrix-check.md`](docs/architecture/board-bitrix-check.md) |
| Monitoring → Logs: every Bitrix write recorded by the CLIENT (never unseen, never blocked), an audit context at every call site (a test scans for it), each attempt its own entry, no secret / phone / chat text, names out after 60 days and rows after a year, super admins only, one owner notice per streak of three Bitrix failures (a safety check never counts) | [`docs/architecture/activity-log.md`](docs/architecture/activity-log.md) |
| Settings → Facebook ↔ Bitrix: the Meta Conversions API for CRM credentials — DB over env, the token never returned or logged, Test only ever re-sends an event Meta already counted, a warning is not a failure, Save re-proven on the server | [`docs/architecture/meta-crm-settings.md`](docs/architecture/meta-crm-settings.md) |
| Where AI may change stored operational state, and the verdict on each | [`docs/architecture/ai-decisions.md`](docs/architecture/ai-decisions.md) |
| Asking the owner when AI is still not sure after Claude: one question at a time, plain-words answers, lessons kept in the person's own words, accounting's "Not charging" reasons | [`docs/architecture/ai-learning.md`](docs/architecture/ai-learning.md) |
| How a decision is reached, why `hold` and `unknown` are opposites, and what a mode may never do | [`docs/architecture/decisions.md`](docs/architecture/decisions.md) |
| Where an operational notice goes, and what it may never say | [`docs/architecture/operational-notifications.md`](docs/architecture/operational-notifications.md) |
| Answering Wenze in Telegram: who may be obeyed, what a reply may choose, and why the bot never touches source code | [`docs/architecture/control-channel.md`](docs/architecture/control-channel.md) |
| Answering in your own words: a model may propose a profile change from a closed list, and only the owner's Yes to the exact change makes it | [`docs/architecture/control-channel-typed-changes.md`](docs/architecture/control-channel-typed-changes.md) |
| What Wenze may tell a candidate, and how a person teaches it | [`docs/architecture/recruiting-knowledge.md`](docs/architecture/recruiting-knowledge.md) |
| Answering a candidate outside working hours, the reply guard, the SMS transcript | [`docs/architecture/recruiting-after-hours.md`](docs/architecture/recruiting-after-hours.md) |
| The Finance Monitor's removal (money-code capture, its AI reading, the document reader, the weekly report, the Finance page and Settings → Finance), the Telegram file download that moved for Safety Approvals, and the money-code tables it left | [`docs/architecture/retired-finance-monitor.md`](docs/architecture/retired-finance-monitor.md) |
| AI Reports / AI Insights' removal (they sent a model whole driver transcripts), the retention message labelling that stayed, the admin routes no screen called that went with them, and the tables they left | [`docs/architecture/retired-ai-reports.md`](docs/architecture/retired-ai-reports.md) |
| Safety Approvals: who counts as Safety, which lines of a recruiter's post are a driver (never "Matthew's referral"), why a #Approved / #NotApproved hashtag decides without a model, how an un-replied decision finds its post, what a model may and may not decide (Claude only, never a free model), why an unclear decision is asked of Safety rather than guessed, why a condition ("if CLH is clean") posts and asks nothing, where the rules stop and Claude decides from the whole conversation (only listed drivers, quoting Safety, "Read by AI"), why a question waits, is asked once and is taken back, and how Safety answers the bot's post in plain words | [`docs/architecture/safety-approvals.md`](docs/architecture/safety-approvals.md) |
| Truck Photos: `outbound` / `inbound` in a driver group → a PDF of the truck photos to ONE person, privately — who may mark (never the driver of a solo group with a known account), which photos, the claim before acting, only file ids in the database and the PDF never stored, what the AI may do (only check the words and SORT the photos: the truck, Wenze's hand-over form at the end, every other paper left out only on a sure answer), photos no model saw marked NOT CHECKED BY AI with the owner told, the truck number from the chat title with a disagreeing profile or Board named, CORRECTING a PDF by replying to it (only the recipient and listed people; a model reads the answer into a closed list, anything unclear asked back; rebuilt at once; only a new number in the driver's PROFILE asks Yes / No), a failure told privately to the recipient and nothing ever written in the group, Start before the test message, off by default | [`docs/architecture/truck-photo-reports.md`](docs/architecture/truck-photo-reports.md) |
| Bitrix stage proposals in the recruiting group: read in General, written only in the Bitrix topic; why a model only proposes, why a deal is re-read at the press, forward-only stages, finding a deal by phone before name, when the bot may create a missing contact + deal and why it can never create two, and what never leaves for a model | [`docs/architecture/hiring-stage-proposals.md`](docs/architecture/hiring-stage-proposals.md) |
| Reading a tagged lead's CDL photo into Bitrix: only on a person's tag, only the providers the owner chose for this task (none chosen = nothing read), every value validated by type, a name that differs from the post writes nothing, never over a filled Bitrix field, and no CDL value ever stored in Wenze, logged, put in the activity log or posted in Telegram | [`docs/architecture/hiring-cdl-reading.md`](docs/architecture/hiring-cdl-reading.md) |
| Retention signals, what may never be scored about a driver, the notice rules | [`docs/architecture/driver-retention.md`](docs/architecture/driver-retention.md) |
| The Recruiter Assistant: the owner's own Telegram account (a Python child, `recruiter-assistant/`), only `sender.py` writes to Telegram and only send / forward / an album by reference / mark unread / one edit (a driver's US phone as one line in the owner's own HIRING card, re-checked first) (`test_read_only.py`), chats it opened itself read like the folder and a 2-hour catch-up on first sight, the owner's HIRING command (Opus with read-only tools on the folders' chats, caption and limits built in code, a preview with thumbnails and ✅ always, the HIRING chat re-read after a timeout, never sent twice), "Ask me first" sends a draft only after the owner's ✅ on that message (conditional status moves, a last look at the chat, an hourly cap), "Auto" sends without ✅ only a decision at least `auto_min_confidence`% sure with nothing held (never a question to the owner; the owner told each time; Pause / Off stop it), chats from the owner's Telegram folders, the owner's plain-words chat (page + Wenze bot) whose changes are closed-list proposals applied only on ✅, actions elsewhere (send / forward) only to the folders' chats and the owner's contacts, checked in code twice, off until owner + credentials + rules + chats, credentials write-only under INTEGRATION_SECRET_KEY, a minimal child environment, internal routes on loopback + per-spawn token, the model choosing from a closed action list with code guards after it (no money, CPM ceiling, no card/SSN/links), the daily dollar limit (across every tier of the cheapest-first cascade, whose every answer passes the same guards; Haiku never settles money, HIRING, refusals or Safety), `/learn` lessons kept word for word (no ✅, `/forget N`), the owner's past answers learned from the owner's chats but never from what the assistant sent, no business data in the public repository | [`docs/architecture/recruiter-assistant.md`](docs/architecture/recruiter-assistant.md) |
| When a recovery is worth announcing, and why a suggestion can never apply itself | [`docs/architecture/self-healing-and-learning.md`](docs/architecture/self-healing-and-learning.md) |
| Whether the health being reported is TRUE: switched off vs broken, a watch that supplies its own dependencies, a pass that observed nothing | [`docs/architecture/health-reporting.md`](docs/architecture/health-reporting.md) |
| Economy mode: which background work stands down while the database's monthly transfer allowance is nearly spent, until when, and why it is never a throttle | [`docs/architecture/economy-mode.md`](docs/architecture/economy-mode.md) |
| Database changes, migrations, deferred schema decisions | [`docs/database/`](docs/database/) |
| What was deliberately removed and must not be resurrected | [`docs/ARCHIVED_FEATURES.md`](docs/ARCHIVED_FEATURES.md), [`docs/architecture/retired-*.md`](docs/architecture/) |
| The Dispatch Center's removal (the ETA schedules it kept went later, see the next row) | [`docs/architecture/retired-dispatch-center.md`](docs/architecture/retired-dispatch-center.md) |
| The dispatcher ETA updates, `/update`, `/status`, `/load` and the pinned-load reading's removal, what stayed (`/location`, Live Locations' ETA, the Datatruck load service), and the tables they left | [`docs/architecture/retired-dispatch-eta.md`](docs/architecture/retired-dispatch-eta.md) |
| Clearing a removed feature's leftover tables, roles and accounts | [`docs/architecture/retired-trailers-qbq-sos.md`](docs/architecture/retired-trailers-qbq-sos.md) |
| Module ownership map | [`docs/architecture/module-map.md`](docs/architecture/module-map.md) |
| Deployment checks | [`docs/deployment/pre-deploy-checklist.md`](docs/deployment/pre-deploy-checklist.md) |
| A feature designed but deliberately NOT built | [`docs/future/`](docs/future/) |

The highest-consequence invariants are summarized in `APP_BRIEF.md` §9. The
linked documents hold the full rules and the tests that guard them.
