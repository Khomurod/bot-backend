<!-- Part of the App Brief. Read ../../APP_BRIEF.md first — it holds the
     purpose, the topology and the "must not break" list. -->

# §7. Automatic and background behavior

**What is true of ALL of them** — the run ledger, the shared fleet snapshot,
data retention, and why nothing is heard until a destination is configured —
lives in [`background-job-rules.md`](background-job-rules.md). This document is
the jobs themselves.

There is **no cron library** — every job is a `setInterval` or self-rescheduling
timer started from `index.js` and stopped by the shared shutdown coordinator.
**They all send real messages to real people.**

Most of them poll on a **short, cheap tick and gate internally** on a
time-of-day or on due rows — so the tick cadence is not the business cadence.

**Jobs with a KNOWN next due time now sleep until it** instead of polling
(`services/dueTimeWakeTimer.js` for weekly jobs, `services/dailyWakeSchedule.js`
for once-a-day jobs, `services/jobQueueScheduler.js` for durable queues). Those
wakes land ON the due moment, so they are more punctual than the poll they
replaced, not less. Every sleep is **capped** (an hour) so a config change is
picked up without a restart, and a failed send always re-arms on a short retry
cadence. Queue workers additionally drain **on the producer's event**, so a
Facebook lead is delivered on the same tick it
arrives — the sweep is only a crash/lost-wake backstop. Guarded by
`tests/facebookWebhookImmediateProcessing.test.js` (a lead is still delivered
without any timer firing), `tests/jobQueueScheduler.test.js` and
`tests/backgroundWakeTimers.test.js`.

| Service | Tick | What it does |
|---|---|---|
| `schedulerService` | 60s + hourly retention | delivers due `scheduled_messages`; hourly, releases a claim a dead process left in `processing` 2h+ past its time — never re-sent: a weekly message that missed one run carries on next week, anything else is marked `failed` (`last_run_status = 'interrupted'`) for a person (a PTI reminder sat stuck May–October 2026) |
| AI learning question (on the scheduler's hourly retention tick, and after a question is queued, answered or skipped) | 1h | sends the oldest queued question for the owner to the notifications group — only while no question is waiting for an answer, and only with Settings → AI → "Ask me when unsure" on. Never throws. `docs/architecture/ai-learning.md` |
| `dataRetention` (on the scheduler's hourly retention tick) | 1h | prunes the eight tables that grow — safety events, AI call log, coaching, resolved findings, finished notices, resolved duplicate reports, `service_runs` idempotency keys, and Truck Photos' photo buffer (30 days) — and Monitoring → Logs' `activity_log`: the driver's / candidate's name taken out after 60 days (2 000 rows a pass, the ids stay), the row deleted after 365 (`docs/architecture/activity-log.md`). Catalogued `data_retention` and recorded through `withRunRecord`, so a prune that stops is visible; it used to report only to `console.error` |
| `telegramDestinationProbe` | 6h, first 2 min after boot | asks Telegram about every configured destination chat; a group upgraded to a supergroup is followed to its new id everywhere (settings, `groups` row, queued notices) before a send has to fail on it. Catalogued `telegram_destination_probe`; see `docs/architecture/operational-notifications.md` |
| `birthdayService` (drivers) | sleeps to the next 08:00, re-checks hourly (was 60s) | wishes at an hour/timezone **hardcoded in the module** (08:00 America/Chicago) — there is no settings row or env var for it |
| `employeeBirthdayWishService` | sleeps to the configured send time, re-checks hourly (was 60s) | one birthday card per employee at the `send_hour` / `send_minute` / `timezone` from `employee_birthday_settings`, claimed and marked sent per employee per day (`docs/architecture/employee-birthday-cards.md`) |
| `groupStatusAiService` | 60s | AI classification of group activity |
| `mileageBonusService` | sleeps to the next Wed 07:00, capped 1h (was 60s) | milestone detection → bonus notification |
| `homeTimeReminderService` | 5 min (first tick +30s) | housekeeping: closing a request whose window passed (nobody is told), plus the retry ride for the internal-alert and manager-notice outboxes. The reminder loop it is named after is gone. |
| `services/homeTime/returnToRoadWatch.js` (`startReturnToRoadWatch`) | 12 min, first tick 4 min | Watches drivers who are at home and decides whether they went back to work — Datatruck load + truck movement. No driver at home means no provider call at all. Files a finding; the corrections pass applies the high-confidence ones. **Each driver is checked inside its own try**: one that throws is counted and its error KIND recorded, and the pass is a failure only when every watched driver failed. Every timestamp it stores comes from a provider or from Datatruck and goes through `lib/database/timestampValue.js` first — an unreadable one becomes null rather than aborting the write |
| `services/homeTime/boardPresenceWatch.js` (`startBoardPresenceWatch`) | 15 min, first tick 2 min | The other half of the same question: WHEN A DRIVER GOES HOME. Reads the Dispatcher Board snapshot somebody else's poller already fetched — no second integration and no extra network call — and opens a cycle when the board has said `HOME`/`VACATION` for twenty minutes, or closes one when the truck is back in the dispatch pool. Writes only through `applyStateTransition`. Three rules keep it from flapping (settle / dwell / hold), so a board a few minutes behind a driver's own message produces silence; only a twelve-hour disagreement files `home_time.board_disagrees_with_state`. Capped at 25 transitions a pass, so a board that suddenly claims the whole fleet went home is a slow problem somebody notices. `blocked` while the board is switched off |
| `roadBonusNotifierService` | 10 min (first tick +20s) | decides each leg's bonus once the driver is back on the road (released / forfeited / held for a person) and posts the released summaries and forfeit notes |
| `duplicateUnitCheckService` | 15 min (first tick +90s) | duplicate-unit / name-mismatch reports (the open driver-match ones reach Needs Attention through the sweep), **and the only writer of `groups.samsara_vehicle_id`** |
| `modelMaintenance` (AI) | daily 06:00 UTC (first tick +3 min), plus a 5-min-debounced verification when the router is refused a model. The hourly wake checks the schedule first; until October 2026 every wake ran the whole pass, ~24 a day. A run that errored is retried at the next wake | re-reads each enabled provider's `/models`; retires what is gone, keeps the operator's order, fills from Wenze's picks; files a `discontinuation` finding and a plain-words Telegram line. A failed listing changes nothing |
| `consistencyService` | 15 min (first tick +120s) | one snapshot → every pure check → findings filed and cleared ones resolved — **then the permitted Tier-1 corrections are applied, in the same guarded run**. Default deny per check; the Findings card shows "Auto-applied N of M" |
| `control/askPass` | rides the consistency timer (15 min), after the contradiction pass and before the notification drain | turns open findings the owner has not yet permitted into ONE plain question each in the notifications group, capped at `max_questions_per_pass` (5 by default; the owner set 1 on 6 November 2026 — one at a time) per pass AND as a standing cap on questions still unanswered — so it asks nothing while the owner is still working through them; `max_questions_per_day` empty means no daily limit; an answer runs it again about fifteen seconds later (`control/askNext.js`) — oldest first, not repeated inside `repeat_after_hours` (72). Also the caller that finally writes `suggest` rows to the decision journal. Asks nothing when the channel is switched off. Before asking, it checks `control_knowledge`: a finding whose condition the owner has already answered "no" to is closed from that answer instead of asked again, and `times_applied` is counted. Also asks about findings whose check IS on autopilot but whose latest decision was `hold` or `unknown` (`operationalDecisions.currentHolds`), with the reason in plain words — before this, granting autonomy could produce silence |
| `control/dailyDigest` | rides the consistency timer, right after the ask pass; acts once a day from 08:00 to 20:00 Chicago time | ONE morning summary in the `needs_attention` group: the questions still waiting (count + the three oldest by name and age — the escalation for what nobody answered), what Wenze changed on its own in the last day, open problems, and workers that need a look. Once a day because the local date is the notice key's discriminator; a part that cannot be read is named as unread, never reported as empty. Off when the control channel is off |
| `safetyApprovals/worker` | event wake from capture, an exact wake when the next decision has settled (5 s after its last item), 15 min idle sweep | reads queued Safety DECISIONS in the recruiting group (`#Approved` / `#NotApproved`, or the words approved / not approved / hire; nothing else is queued) and posts each in the approvals topic as the driver's post with the decision under it — a hashtag with no model call and no download, about 5 s after it is written. A decision it cannot place is asked of Safety in General. Claims under a lease (`FOR UPDATE SKIP LOCKED`); a message edited mid-read is read again (`revision`). AI outage / Telegram error retries at 1→5→15→30→60 min, then `gave_up` after six attempts or a day. Once a day deletes captured messages older than 60 days. `blocked` while Safety Approvals is off |
| `hiringStages/worker` | event wake from capture, an exact wake when the next conversation has settled (10 minutes after its last message; ONE minute after a person's tag), 15 min idle sweep | reads queued candidate conversations from the recruiting group's General topic and keeps ONE card per driver in the group's **Bitrix topic** (never General) a Bitrix stage proposal — first creating the contact + deal when none is open and the candidate is certain (one name, one phone), otherwise asking the recruiter, with the reason. A conversation a person ASKED for (a reply mentioning the bot, since 14 November 2026) is read even with no replies, its post assembled as Safety Approvals does, and the deal created without waiting for a stage, and — with photos and a provider the owner chose — the CDL read into the deal's mapped fields and one comment (`docs/architecture/hiring-cdl-reading.md`); the read ends with a reaction on the tag (👍 / 🤷) — the only thing it ever does in General. Moves nothing itself — a button press does. A creation left without an answer is finished (searched for first) before anything else. Lease + `revision` as above. AI / Bitrix / Telegram failure retries at 1→5→15→30→60 min, then `gave_up` until the next message; a Bitrix failure that ends a read is said once in the topic. Once a day deletes closed proposals, finished queue rows, creation records, notices and CDL read records older than 60 days. `blocked` while Safety Approvals or its stage proposals are off, or no Bitrix topic is saved (conversations wait) |
| `truckPhotos` — reports on the word, `truckPhotos/sweep` on the scheduler's hourly retention tick | event (a claimed `outbound` / `inbound`, 5 s settle, one report at a time); 1h sweep | makes the PDF of a driver group's truck photos and sends it privately to the one recipient, then 👍 on the word; a failure is told to the recipient, never in the group. The hourly sweep closes a claim a restart left `pending` 30 min+ and tells the recipient. Recorded as `truck_photo_reports`; `blocked` while switched off in Settings → Truck Photos (`docs/architecture/truck-photo-reports.md`) |
| `boardBitrix/timer` | 15 min, first pass 5 min after boot (and at once when switched on) | the Dispatcher Board (the source of truth) against Bitrix24: active drivers in the dynamically discovered DRIVER RELATION pipeline, their Trucks items and stage. Each difference is stored and normally asked **one at a time**, with a recommendation and — when Wenze can do the fix itself — a button per fix plus Skip; only the owner and the people listed in Settings → Dispatcher Board are obeyed, and a tap writes only after Bitrix is read again. Status sync is a separate setting: off by default, dry-run audit, or explicitly confirmed live. Live changes `STAGE_ID` only after 20 minutes, strict name + exact fleet/unit identity, current Board/deal re-reads, a per-pass mass-change stop and a durable idempotency claim. AI may interpret catalogue labels, safe schema metadata and aggregate category/stage counts but never sees driver data or writes. A new mapping must repeat on two checks; opaque labels matched to historical ids also require explicit admin approval, structural or large count drift needs approval, promotion resets sync to off, and zero selected active trucks blocks the pass. **Nothing is decided from an incomplete read or an unproven candidate**. `blocked` until switched on or Bitrix connected; paused in economy mode. Since 14 November 2026 a pass whose status sync **threw**, or whose **every** attempted update failed or was refused, is an `error` in the run ledger (some failing while others go through is not — the counts are on the card); a pass that compared says `compared: true`, so a person's "done" still trusts it. Every attempt is an entry in Monitoring → Logs (`docs/architecture/board-bitrix-check.md`, `docs/architecture/activity-log.md`) |
| `metaCrm/stageSync` | 15 min, first pass 4 min after boot | reads pipeline 0 deals Bitrix changed in the last seven days and reports each Facebook lead's stage to Meta's Conversions API for CRM — every Facebook lead filed in the last seven days → `Lead` (once, from the `leads` row), Interested / Documents / Talking to Dispatch / Sent to Safety → `Qualified`, Hired → `Converted`, Lost → `Lost`; New and Contacting say nothing. Once per lead per event (`meta_crm_events`), one event per request; an event counts as sent only when Meta reports it received (a 200 with 0 received is a failed attempt), five attempts or Meta's seven-day window then `gave_up`. Reads Bitrix only. Reads its credentials from Settings → Facebook ↔ Bitrix on every pass (env `META_CRM_*` as fallback), so a save takes effect next pass; `blocked` while switched off there or while the dataset id or token is missing |
| `dispatchBoard/poller` | settings-driven, default 5 min (60–3600s), first read +60s | reads the Dispatcher Board into `dispatch_board_rows` and stops there — **the only writer of the snapshot**, read by the home-time board watch above and by the Board ↔ Bitrix check below. Decides nothing, sends nothing, and **never marks a row absent on a pass that failed**: "we could not read the board" and "nobody is on the board" are opposite facts. `blocked` while it is switched off or unconfigured |
| `fleetCrossCheck/daily` (`dailyRead().start()`) | 24 h, first read +30s | reads Datatruck's driver list and the last week of loads (a handful of GETs, shared allowance — `gross-race.md`) and holds them **in memory** for the sweep's Board ↔ Wenze ↔ Datatruck check (`checks/fleetCrossCheck.js`). Writes nothing but its run record (`fleet_crosscheck_datatruck_read` — `blocked` while Datatruck has no token). A failed read is retried after 30 minutes and keeps the last good one for up to two days; without one the check refuses to run, so nothing it filed is resolved by a missing source |
| `recruiterCallSyncService` | self-rescheduling `setTimeout` | RingCentral call-log sync |
| `ringCentralTokenRefreshService` | daily, plus once at boot | renews each recruiter's RingCentral OAuth login (refresh tokens expire in 7 days and rotate on use) and flags a dead grant as `rc_auth_error` |
| `facebookWebhookService` worker | drains on arrival; retry wakes on `next_retry_at`; 15 min idle sweep (was a 5s poll) | verified Meta webhook events with retry — five attempts (1/5/15/60 min apart), then `abandoned` and one notice to the leads group |
| `databaseUsageService` | 60s flush | persists the estimated monthly database transfer and logs once at 80/90/95% of the budget |
| `memoryWatchdog` | **off by default**; 15 min when on | heap/RSS pressure logging. Requires `MEMORY_WATCHDOG_ENABLED='true'`; `MEMORY_WATCHDOG_INTERVAL_MS` is clamped to ≥60s |
| Python leads child | supervised process; **liveness probed every 10 min** (first probe +60s) | Meta + RingCentral webhook intake. The probe GETs the child's own `/health` on loopback and records the answer in the run ledger — a spawn is a lifecycle event, not a heartbeat, and before the probe existed a healthy child read `stale_stopped` after an hour |
| leads-bot RC subscription reconciler | 15 min (first pass +3s) | re-registers the inbound-SMS subscription **only when the recruiter extension set changes** — so a recruiter who onboards after boot has their replies mirrored without a restart — or when RingCentral reports it no longer `Active` (one status read per tick) |

Event-driven (no timer) but equally live: the driver-group message pipeline
(`bot/handlers/groupCaptureHandlers.js`) fans a single incoming message out to
home-time detection, auto-reactions and the recent-message buffer. (It also
recorded pinned-message snapshots until the pinned-load reading was removed on
2026-10-23.)

**None of this depends on a browser.** Every job above is started by
`index.js` at boot and stopped only by the shutdown coordinator; no route, no
login and no admin page starts, feeds or keeps one alive. Birthdays,
Samsara/ELD reads and the alert queues all continue with the
admin panel closed — the panel is a viewer, never the engine. (Nothing in `server/routes/**` calls a
`start*Service`, and no route module holds an interval at all.)

### The database transfer budget, and economy mode

**Moved to [`database-transfer.md`](database-transfer.md)** (§7b): the meter,
the 80/90/95% warnings, what spends the allowance, and **economy mode** — the
dated switch that stands half the background work down while the allowance is
nearly spent. A job that does not start, or runs every four hours instead of
every five minutes, may be economy mode and not a fault: check there first.

### Browser polling (the admin panel)

Every automatic refresh in the panel goes through
`admin/src/utils/useVisibleInterval.js`, which **skips ticks while the tab is
hidden and stops entirely when the section is closed**, then refreshes once on
return. A dashboard left open overnight therefore costs nothing.

| Page | Interval | Notes |
|---|---|---|
| Live Locations | **2 min** | server snapshot cache is 90s, so several tabs collapse onto one build; the explicit Refresh button passes `force=true` |
| Leads | 45s | new leads also arrive by Telegram, so the page is not the notification path; an unchanged list is answered 304 from a 32-character fingerprint and never read (§7b) |
| Scheduled messages | 60s | was an ungated 30s `setInterval` that polled from background tabs forever |
| Mileage bonuses | 8s | **only while a run is in progress** |
| Gross Grand Prix (public, `/dispatch`, `/dispatchteam`) | 30s | 5s only while the server is still reading the week after a restart; the answer is held in memory and costs no query, and Datatruck is read at most once a minute however many screens are open. Each answer names the page build; a screen on an older one reloads itself (`docs/architecture/gross-race.md`) |
| Gross Grand Prix Samsara events (`GET /api/gross-race/safety`, only a screen opened with the secret link) | 10s | answered from memory between reads, so Display's "show it again" arrives within seconds; the last half hour of `driver_safety_events` read at most once every 30s however many screens ask, and only while one asks; a clip not on the server yet is looked for in Samsara (GET only) once a minute, for twenty minutes after the event (`docs/architecture/gross-race-safety-events.md`) |
| Recruiters leaderboard (public) | 60s | only in "today" mode; the server keeps the answer until a call, a recruiter or the KPI settings change (5 min at most), so a poll in between costs no query |

Do not add a bare `setInterval` that fetches — use the hook, or the next
dashboard left open on a wall display becomes the largest line in the transfer
bill.

### Idempotency ledgers — do not weaken

Each of these stops a duplicate real-world action (a second message, a second
payment notification, a second bonus). **Never turn a successful send into a
retry.**

| Guard | Stops |
|---|---|
| `mileage_bonus_notifications` UNIQUE `(driver_normalized_name, threshold_miles)` | the same milestone being announced twice |
| `mileage_bonus_runs` (leased, unique `run_key`) | a weekly **run** overlapping or replaying itself |
| `service_runs` | a scheduled service firing twice for one due window |
| `facebook_webhook_events` (`leadgen:<pageId>:<leadgen_id>`) | a re-delivered Meta lead being posted twice; `telegram_posted_at` stops a RETRIED event posting it again |
| `facebook_lead_sms_mirrors` | an SMS reply being mirrored twice |
| `meta_crm_events` UNIQUE `(leadgen_id, event_name)`; a `sent` row is never pending again | a lead's hiring stage being reported to Meta twice — a deal moving Interested → Documents → Sent to Safety is one `Qualified` |
| `driver_road_history.bonus_posted_at` (atomic claim) | a completed road leg being announced twice |
| `hiring_stage_crm_records` UNIQUE `(chat_id, root_message_id)` + partial UNIQUE `(phone)` while in flight; each step recorded before its Bitrix call, an unanswered one searched for before any add | a second Bitrix contact or deal for one candidate — on a retry, a timeout, a redelivered message, the same driver posted twice or a second tag asking for the same lead (`hiring_stage_threads` UNIQUE `(chat_id, root_message_id)`: one conversation, one card) |
| `hiring_stage_notices` UNIQUE `(chat_id, root_message_id, notice_key)`, reserved before the send | the same "created" / "ambiguous" / "Bitrix error" notice in the Bitrix topic twice |
| `hiring_stage_cdl_reads` UNIQUE `(chat_id, root_message_id, request_message_id)`; a `written` row ends the conversation's reading | the same CDL read and written twice — once per tag at most, never again once written, however often the conversation is read again |
| `hiring_stage_renames` UNIQUE `(chat_id, root_message_id, deal_id)` + partial UNIQUE one open per conversation; a press claims `pending → applying` | a placeholder deal offered for renaming twice, or one press renaming it twice |
| `responses` UNIQUE `(driver_id, question_id)` | a driver answering one question twice |

`bot_sent_messages` belongs to this family but is **not** a guard — it is the
after-the-fact record of what was sent (§4).

---

## Load lifecycle watch (every 10 minutes, first pass 5 minutes after boot)

`services/loads/lifecycleWatch.js`. Works out what each active load is actually
doing — assigned, heading to pickup, at pickup, loaded and moving, at delivery,
delivered, empty — and writes it to `load_lifecycle`, one row per Datatruck
order.

**Dispatch status is a plan, not an observation.** A load reads `dispatched` the
moment somebody assigns it, often days before the truck moves, and frequently
still reads `in_transit` long after delivery because nobody went back to change
it. So the phase comes from **where the truck is**, with the board as a
corroborating signal.

Two things follow, enforced in `lib/loads/lifecycle.js` rather than left to a
caller:

- **Arrival is observed, departure is remembered.** "At pickup" is a distance
  measurable right now. "Delivered" is not: it is the truck having been at the
  receiver and then left, and a truck 200 miles short of a receiver looks
  identical to one 200 miles past it. `was_at_pickup` and `was_at_delivery` are
  OR-ed and never cleared, because a departure is not evidence the arrival was
  imagined.
- **A conflict needs positive evidence, not merely a board that is ahead.** A
  lagging board describes almost every delivered load, so only a board claiming
  MORE than the coordinates support was ever considered — and production showed
  that is still not enough: **75 of 235 loads came back conflicted, a third of
  the fleet**, which is not a list anybody reads. Two innocent situations were
  being caught. A truck parked mid-trip with the board marked loaded lands on
  `assigned` for want of a remembered arrival, and produced "the truck has not
  left the shipper" about a truck three hundred miles from it. And a delivered
  load this watcher started following late produced "the truck is still at the
  receiver" about a truck driving away from it — absence of memory is not
  evidence that the delivery did not happen.

  A conflict now requires the truck to be seen somewhere the board's claim
  cannot be true from: **delivered while the truck is at the shipper** (the
  strongest — a completed delivery recorded for a truck at the pickup),
  **delivered while a load we have actually been watching was never seen at the
  receiver**, or **loaded while the truck is still at the shipper**. Everything
  else where the board runs ahead is recorded as the signal
  `board_ahead_of_what_has_been_observed`, which keeps the confidence honest
  without making it somebody's question.

  **"Loaded while still at the shipper" waits three hours** (`loadingGraceMinutes`,
  measured from when the CURRENT stay at the pickup began — the `at_pickup`
  phase start, not `first_at_pickup_at`, which keeps the first visit forever). Dispatch marks a load loaded at
  check-in and loading takes hours, so before that it is the signal
  `loading_at_the_shipper`, not a disagreement. **A load whose pickup and
  delivery are the same place in Datatruck** (within the 3-mile stop circle) is
  an address problem, not a phase question: nothing is concluded from its
  coordinates, a finding is filed, and ONE notice per load (`load_address`, no
  daily discriminator) asks for the stops to be fixed.

  **What the chat reads.** A notice names the driver ("Unit 310 — NAME", from
  the group title) and writes each disagreement as a sentence
  (`lib/loads/lifecycle.js describeConflict`). The stored codes are never shown:
  they are long enough that the composer's credential filter replaced them with
  `[redacted]`. The once-a-day repeat guard reads the real stored key prefix
  `load_lifecycle:load:<order>:`; it read `load:<order>` and never matched.

  **A second opinion before the chat hears it** (`load_alarm_review`,
  `lib/loads/alarmReview.js`). A disagreement not already said today is shown
  to an AI as statuses, distances, speed and GPS age — no name, address or
  coordinate. A confident (≥ 80) "likely bad data" keeps it out of the chat
  (`heldByAi` in the pass summary); anything else sends it with one added
  sentence, "Wenze's read: …". The finding is filed either way, with the
  review in its evidence — supplied again on every pass (from the per-day
  memory, so no second model call), because the finding's evidence is
  replaced whole. AI being unavailable changes nothing, and a malformed
  answer (a confidence that is not a plain number, say) sends the notice.

**WHO the load belongs to is attached only when it is certain.** A load carries
a unit NUMBER, and a number is not a truck: Company 310, Owner-Operator 310 and
Lease 310 are three of them, and production carries ten numbers held in more
than one active driver group. The watch attaches a person only when **exactly
one** driver holds that number; `load_lifecycle.person_id` is the column every
later feature joins on, and a load with no person is one somebody can still read
while a load with the wrong person is a wrong answer nothing downstream can
detect. The contradiction itself is `identity.unit_open_twice`'s to report.

And it **removes** one already there when the number becomes ambiguous — the
store's upsert keeps a stored value when handed null, so without an explicit
clear, loads stamped by the earlier bare-unit lookup would keep the wrong human
forever. Only a holders read that **succeeded** may clear it: "there is nobody"
and "I could not check" are opposite answers, and a database outage must never
erase a correct driver.

A conflict never moves the phase. It files `load.phase_unclear` at the `warning`
tier, which has **no registered action**, so "Wenze never guesses a load's
status" is true by construction rather than by care.

**Cost:** one fleet fetch and one order window per pass, matched locally, so
ninety loads cost the same as one. It deliberately does not build the Live
Locations snapshot, which geocodes and computes ETAs nothing here reads.

The driver on a load is resolved through `driver_units` to a **person**, not a
chat, so a truck or group change does not detach a load from its history.

**A load the board stops returning is retired** (migration 0063,
`retireMissingLoads`). The watch only ever reads Datatruck's order window (two
days back, five ahead), so a load that drops out of it is never looked at again
and its phase freezes. Production, 2026-10-02: 713 tracked for about a hundred
trucks, 289 frozen in `assigned` — and every reader treated the frozen phase as
now, so a load frozen `in_transit` contradicted a driver at home and one frozen
`empty` fed retention's "sitting empty since" for weeks. Now each pass marks
`retired_at` / `retired_reason` (`delivered`, or `left_the_board`) on every
load missing from the window for more than an hour — **only on a read that
succeeded**, because a failed fetch hands back the last good list — and an
order that reappears is current again on its next observation. It is a soft
mark: the 30-day prune still deletes. Every reader that means "now"
(`driverContext` loads and the contradiction screen, retention's
`empty_since`, the health summary) filters `retired_at IS NULL`.

Visible on `/api/health` → `operations.loads`: how many loads are CURRENT, in
what phase, how many are unclear, how many have a board disagreement, and how
many are retired.

## Fuel (removed October 2026)

The fuel-stop reminder (`fuelStopAlertService`, 150 s) and the fuel risk watch
(`fuel_risk`, 20 min) were removed at the owner's request, together with
`truck_fuel_readings`'s writer and `/api/health → operations.fuel`. The Samsara
vehicle-stats request now asks for `gps` only.
`docs/architecture/retired-fuel.md`.

## Dispatcher ETA updates (removed October 2026)

The 90-second ETA scheduler (`dispatchEtaUpdateService`, catalogued
`dispatch_eta`) was removed at the owner's request with `/update`, `/status`,
`/load` and the pinned-load reading. Migration 0081 deletes its health rows.
`docs/architecture/retired-dispatch-eta.md`.

## Safety coach (every 6 hours, first pass 20 minutes after boot)

`services/safety/coach.js`. Reads safety events as a **pattern** rather than one
incident at a time, and says one useful thing to a driver who has a habit.

The events themselves are new. The Samsara poller has been formatting them,
sending them and throwing them away, so `driver_safety_events` (migration 0033,
written by `samsara-integration`) is the missing half. Every query groups by
`person_id`: a safety history that resets when a driver changes truck hides
exactly the driver a pattern would find.

**Two hard lines.**

*AI never decides whether a driver is coached, only how the sentence reads.* The
decision is arithmetic in `lib/safety/patterns.js`, which is pure and has no
model in it. With every provider dead, every driver who should be coached still
is, in a fixed sentence that names the habit, the count, the window and the one
thing that helps.

*Nothing here decides anything about a person's job.* No score, no ranking, no
fine, no recommendation. A model answer containing any of a broad list —
discipline, warning, points, score, probation, "your pay", "your job" — is
rejected and the fixed sentence is sent. The word "warning" is on that list in
every sense: "written warning" walked past an earlier list that only knew
"warning letter".

**One habit per pass**, the commonest. A message listing three faults is a
reprimand however warmly it is worded, and nobody changes three habits at once.
A habit coached in the last fortnight is not raised again; coaching one habit
does not silence a different one.

Samsara's four spellings of a behaviour (`HarshBraking`, `harsh_braking`,
`Harsh Braking`, `HARSH-BRAKING`) collapse to one. Counted separately each has
one event, nothing reaches a threshold, and the feature silently never fires.

A crash is never a coaching moment. It is an incident, and a person owns it.

Driver messages go through `homeTimeDriverChannel.sendToDriverGroup`, the one
choke point for everything said to a driver group, so the silent-mode switch
applies. When the driver cannot be reached the note goes to the operations chat
instead of nowhere. A heavy pattern is escalated to safety management with the
numbers that justified it, and says explicitly that no automatic action was
taken.

Visible on `/api/health` → `operations.safety`.

## Driver message annotation (every 15 minutes, first pass 3 minutes after boot)

`services/retention/chatAnnotator.js`, run ledger key `chat_annotation`.
Classifies driver-group messages recorded since the owner switched capture on
(2026-10-06) — at most 120 per pass, from the last 72 hours — so the retention
watch's chat signals have something to read. `blocked` while capture is off.
**Only a message with a leaving cue is sent to a model**
(`services/retention/leavingCue.js`); the rest are recorded as unread `no_signal`
without a call.
See `docs/architecture/driver-retention.md`.

## Retention watch (every 4 hours, first pass 15 minutes after boot)

`services/retention/watch.js`. Scores every active driver from facts other
features already recorded, and posts to the `retention` notification category
when the score crosses a threshold. **Operations chat only — never the driver's
own.**

Deliberately slow. Nothing here is urgent in minutes: a driver five weeks past
the allowance will still be five weeks past it at teatime, and a slow timer is
the cheapest guard against the failure this feature is most likely to have,
which is saying too much.

**The decision is arithmetic** (`lib/retention/signals.js`, pure). With every
provider switched off the same drivers are flagged with the same reasons; AI
words one sentence and is given counts and reason phrases with no name and no
message text.

**A signal is something the COMPANY did or something the driver SAID** — weeks
past the allowance, a home window promised and missed, bonus earned and unpaid,
days sitting empty, a message that read as leaving. Never an assessment of the
driver. `refuseEmploymentLanguage` refuses a notice that strays, on the model's
output and again on the finished body.

Said once. Said again only when the score rises by 3 or more, or a week has
passed. An acknowledgement from Drivers → Retention buys silence until it
gets materially worse — never indefinitely.

## The roster itself

Every job on this page is started and stopped in one place:
`services/backgroundServices.js`, split out of `index.js` when that passed the
size limit. It is a list of calls, not a framework, and the comment beside each
one says what that service may SEND — several can message a driver or spend
money. `tests/backgroundServices.test.js` asserts that everything started is
also stopped, which is the failure a split like that introduces quietly: a job
whose `start` moved and whose `stop` did not keeps running in a process that was
supposed to have gone away, and nothing fails.

What stayed in `index.js` is the process itself — the bot, the HTTP server, the
database, the leads child process, the Recruiter Assistant's supervisor and the
memory watchdog — because the ordering around those is boot sequencing rather
than a roster. The Recruiter Assistant (`recruiter-assistant/`, December 2026)
has no timer in the hub at all: its Python child keeps its own minute tick and
reports to the run ledger (`recruiter_assistant`) every five minutes; while it
is off the supervisor records `blocked` (`docs/architecture/recruiter-assistant.md`).

## Self-healing watch (every 30 minutes, first pass 10 minutes after boot)

`services/operations/selfHealing.js`. **Adds no recovery.** Every recovery it
reports already ran silently — token refresh, provider cooldowns, model
retirement, outbox backoff. What was missing is the noticing, because "Wenze
fixed itself" and "Wenze has been broken for three days" look identical from
outside.

Nothing probes an external service; every observation reads what the application
already recorded about its last real attempts. A source that cannot be read is
**unknown, never failed**.

Four rules in `lib/operations/healthTransitions.js`, pure: three consecutive
failures before anything is said; **recovery announced only where the failure
was**, so a blip that self-corrects produces zero messages rather than one;
flapping said once and then silent; nothing said twice. `announced_status` is
stored rather than held in memory because Render deploys several times a day and
an in-memory version would re-announce every outage on each one.

Recovery → `self_healing`, and says nothing is needed. Failure and flapping →
`system_errors`, and say what does.

## Learning pass (every 12 hours, first pass 25 minutes after boot)

`services/operations/learningPass.js`. Notices that Wenze keeps being corrected
the same way — three reverts of the same `action_key` in a fortnight, or
repeated refusals of the same kind on recruiting drafts — and **proposes**
something about it to the `ai_learning` category.

**Nothing it produces takes effect.** `lib/operations/learning.js` returns plain
data with no function in it; the service stores and sends; the schema allows
`proposed`, `accepted`, `dismissed` and has no status meaning "applied
automatically". Accepting records that an administrator agrees — the change is
then made by hand. A decision holds: the next pass refreshes the evidence
without reopening the row.

Slow on purpose. A pattern needing three reverts in a fortnight does not become
visible in an hour, and a proposal about how Wenze should behave is the last
thing that should arrive often.
