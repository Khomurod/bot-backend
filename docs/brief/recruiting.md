<!-- Part of the App Brief. Read ../../APP_BRIEF.md first — it holds the
     purpose, the topology and the "must not break" list. -->

# §4c. Recruiting and leads

Everything from a Facebook lead arriving to a recruiter's KPI score: the webhook
chain, which recruiter's number texts a candidate and which message they send,
what Wenze may say to a candidate on its own, and the Customer Inquiries desk.

Split out of §4 when that document ran out of room under the 500-line limit —
the same treatment home time got, and for the same reason.

- **Facebook/Meta leads**: Meta → `POST /webhook` (raw-body proxy, Node) →
  Python worker verifies `X-Hub-Signature-256` → posts verified events back to
  `/api/internal/facebook/webhook-events` (shared secret) →
  `facebookWebhookService.js` queues and dedupes (`facebook_webhook_events`,
  key `leadgen:<pageId>:<leadgen_id>`) → `facebookLeadEventProcessor.js`
  fetches the lead via Graph → formats → posts to the leads Telegram group →
  creates a Bitrix24 CRM lead (best-effort; CRM failure never blocks the
  Telegram post) → fires auto-SMS **from the assigned recruiter's number** →
  mirrors SMS replies two-way.
- **Only a lead with a name AND a phone number becomes a Bitrix record**
  (owner, 18 November 2026; `lib/recruiting/crmLeadGate.js`, checked in
  `bitrix24Service.createCrmRecordFromLead` before Bitrix is asked anything):
  at least two letters of name, and a number the SMS sender could text
  (`lib/phone/e164.js` `toE164`). Otherwise the lead is still posted to the
  leads Telegram group and filed in the Leads tab as `skipped`. Wenze never
  turns a Facebook COMMENT into a lead: the Page is subscribed to `leadgen`
  (and `messages`, which only reach Telegram), never to `feed`. Commenters
  appearing as leads in Bitrix come from outside Wenze (most likely Bitrix's
  own Facebook connector in the Contact Center). `tests/crmLeadGate.test.js`.
- **A lead whose OWN form answers rule them out goes to Lost, untexted**
  (owner, 23 November 2026). The strict form closed itself on a wrong answer
  and cost $416 per 1000 impressions against $36; the "light screen" form
  (1296243945998781) takes every answer instead, and the bot does the sorting:
  a plain **No** to a valid Class A CDL, 2+ years of verifiable OTR, or a 1099
  OTR position (`services/facebookLeadScreening/rules.js` — recognised by the
  question's words, any form; an ambiguous old question never counts) closes the
  converted deal as **Lost** with the reason in the "Lost reason" field
  (`config/facebookLeadScreening.json`: pipeline, stages, field and item ids;
  `enabled: false` stops it), leaves a note on the deal, posts one line under
  the lead in the group, and sends **no auto-SMS** (it promises a call). The
  lead is still posted, filed in Bitrix and the Leads tab first. Only a deal at
  New Lead or Contacting is closed — one a person moved on is left alone, one
  already Lost is not closed again; every attempt is in Monitoring → Logs
  (`facebook_lead.screening`). Bitrix's Lost then reaches Meta as `Lost`.
  **The driving-record question only FLAGS** (owner, 23 November 2026): it is
  written in negatives ("No DUI/DWI…, no more than 2 violations…"), and the
  first lead to answer "no" (deal 8183) meant "none of those". A No there no
  longer closes anything: the lead goes to the recruiters and gets its auto-SMS
  as usual, with one "⚠️ check it on the call" line in the group.
  `tests/facebookLeadScreening.test.js`, `tests/facebookLeadEventProcessor.test.js`.
- **A lead event is tried at most five times, then abandoned** — retries wait
  1, 5, 15 and 60 minutes, so a short outage is ridden out. The fifth failure
  marks the event `abandoned` (never claimed again) and posts ONE notice to the
  leads group; Retry on the admin Facebook Leads page restores a fresh budget.
  Until October 2026 there was no end: a May test lead had 9,041 attempts.
- **A retry never repeats what already happened.** The Telegram post is
  stamped in `facebook_webhook_events.telegram_posted_at` and skipped once
  stamped; the Bitrix record is reused once the `leads` row carries its id; the
  SMS is skipped once `sms_from_number` is set. Before this, each retry of an
  event that failed after the post put the lead in the group again.
  `tests/facebookWebhookRetryLimit.test.js`, `tests/facebookWebhookQueuePg.test.js`.
- **An inbound SMS forwarded to Telegram registers its own reply mirror**
  (`leads-bot/webhook/connect_command.py` `_register_inbound_sms_mirror`), and a
  recruiter's reply to the forward goes back as SMS through it. Until October
  2026 that function named `TELEGRAM_CHAT_ID` without importing it. The
  NameError was swallowed as a warning, no mirror was ever registered, and every
  such reply failed with "No auto-SMS mirror found". Every other test patched
  the function away; `test_rc_forward.TestInboundSmsMirrorRegistration` runs
  its real body.
- **The leads bot also works in a recruiter's private chat** (owner,
  2 December 2026). The group keeps everything; a recruiter who pressed Start
  in the leads bot and was linked on their card (Settings → Recruiters &
  Numbers → Telegram) also gets privately the leads, texts and answers on THEIR
  number, and can answer there: the SMS leaves from their number and the answer
  is shown in the group. A copy is a link to the group's mirror row
  (`recruiter_dm_messages`), never a second row; an unlinked chat cannot send.
  `docs/architecture/leads-bot-private-chat.md`.
- **The lead's text comes from whoever Bitrix24 assigned it to.** Bitrix assigns
  asynchronously, so `facebookLeadSmsSender.js` re-reads `crm.lead.get` on a
  bounded poll (the *assignee wait* setting, default 25s at 5s intervals) —
  **and follows a lead into the deal it was converted into**, because in this
  Simple-CRM portal the round-robin that picks a recruiter fires on the DEAL
  while the lead keeps the webhook owner forever (see
  `docs/architecture/recruiter-sms-sender.md`),
  matches `ASSIGNED_BY_ID` to `recruiters.bitrix_user_id`, and sends with that
  recruiter's own RingCentral credentials. **RingCentral refuses an SMS whose
  `from` is another extension's number** — no token, super-admin included, can
  send on someone's behalf — which is why per-recruiter credentials exist at
  all. It also refuses one that is not **E.164**, and recruiter numbers are
  stored as an admin typed them, so every send goes through
  `lib/phone/e164.js`; a rejection is then checked against what that extension
  really owns instead of being reported as an opaque `MSG-245`. Any gap (nobody
  mapped, no assignee yet, unmapped assignee, broken credentials, an unusable
  stored number, a number not on the extension or not SMS-capable, a rejected
  send) falls back to the shared number `RC_FROM_NUMBER`; **a lead is never left
  un-texted** (except one its own answers rule out, below), every fallback an operator could fix is stated in the Telegram
  thread, and the reason is stored on the mirror row (`fallback_reason`) so it
  can be queried rather than only read.
- **The assigned recruiter chooses the WORDS too, when they have written any.**
  Facebook Leads → Auto-Reply Setup has a **Recruiter messages** section listing
  every active recruiter (Sofia, Kimberly, Jaime, and anyone added later — it is
  driven by the `recruiters` table, not a list in code). One optional template
  each, deliberately not a second scheduling engine: when the assigned recruiter
  has a non-blank one it is used, otherwise the existing global time-window
  rules and the outside-hours fallback decide exactly as before. `{rep_name}`
  renders as the recruiter who is actually texting, falling back to the settings
  rep name when the lead goes out on the shared number. The Bitrix assignee is
  therefore resolved BEFORE the template is picked — one bounded poll per lead,
  not two — and the same resolution is what sends. A blank template deletes the
  row, so "no custom message" has exactly one representation, and a database
  failure reading it silently falls back rather than costing a lead its text.
  `facebook_lead_recruiter_messages`, guarded by
  `tests/facebookLeadRecruiterMessages.test.js`,
  `tests/facebookLeadRecruiterFlow.test.js` and
  `tests/facebookLeadRecruiterMessagesPg.test.js`.
- **A lead that has already been texted is never texted again.**
  `leads.sms_from_number` is the record of it, checked before every send, which
  closes the admin retry button and the at-least-once crash window alike — and
  makes every lead processed before per-recruiter sending immune to a resend.
- **The Bitrix mapping can be done from the panel, not by hand.** Settings →
  RingCentral → Bitrix24 → **Match recruiters to Bitrix users** reads the
  portal's user directory (`user.get`, so the inbound webhook needs the `user`
  scope) and maps recruiters to Bitrix users by phone or full name. It applies
  only strong, unambiguous matches; a first-name-only guess is proposed for
  confirmation, an existing mapping is never overwritten, and previewing is a
  separate call from applying. Details and the refusal rules:
  `docs/architecture/recruiter-sms-bitrix.md`.
- **Recruiters attach their own number themselves.** An admin mints a link
  (Settings → Recruiters & Numbers → Invite a recruiter, or `POST /api/recruiters/connect-link`); the
  recruiter opens `/ringcentral/connect/:token`, signs in to RingCentral, and
  the app stores an OAuth refresh token plus the extension identity it read
  back. No secret changes hands, and the sending number cannot be typed wrong.
  The older path — an admin pasting that recruiter's JWT — still works and is
  used when there is no login.
- **Wenze is taught what it may tell a candidate, and confirms it first.**
  Facebook Leads → **Teach Wenze**: an administrator types a sentence in
  ordinary language ("company driver pay is 77 cents per mile"), Wenze restates
  what it believes should change, and **nothing is in use until they agree**.
  Three kinds — a `fact` it may say, a `boundary` it must never say, a
  `correction` that overrides both. Nothing is ever overwritten: a changed rate
  produces a new row that supersedes the old one, which stays with the dates it
  was true, because "what were we telling candidates in August" gets asked after
  a dispute. `recruiting_knowledge`, `docs/architecture/recruiting-knowledge.md`.
- **Outside working hours, Wenze continues the conversation as the assigned
  recruiter.** A lead that arrives at 9pm on a Friday is answered by the
  candidate within minutes and then hears nothing until Monday. Wenze now
  replies on the same recruiter's number, through the same `sendSmsAsRecruiter`
  — **but only from what has been approved above**, and only when an
  administrator has switched it on. With nothing approved it answers nothing.
  A draft naming a figure no approved statement contains, or promising,
  guaranteeing, approving, waiving, hiring or setting a start date, is
  **refused whole** rather than edited; the candidate then gets one fixed line
  saying a recruiter will follow up, and a human is told which conversation
  needs them. Capped (four replies by default), silent in quiet hours (21:00–08:00),
  and stood down the moment a recruiter replies. Every reply is posted into the
  recruiter's Telegram thread marked as Wenze's, so they read what went out in
  their name before answering on top of it. **No employment decision, ever.**
  Configured at Facebook Leads → Teach Wenze; `recruiting_hours_settings`,
  `recruiting_ai_conversations`, `docs/architecture/recruiting-after-hours.md`.
- **A recruiter's own typed reply is now recorded**, as `outbound_recruiter` on
  the mirror ledger. It used to be sent and forgotten, so the database held the
  opening line and the candidate's answers and nothing in between — anybody
  reading that thread back was reading half a conversation and could not tell.
- **Facebook learns which leads become drivers.** Every 15 minutes
  `services/metaCrm/stageSync.js` reads the hiring-pipeline (0) deals Bitrix
  changed in the last seven days and reports each Facebook lead's stage to
  Meta's Conversions API for CRM, keyed by the leadgen id (the `leads` row's
  `external_id`, found through the deal's `LEAD_ID`). The owner's mapping,
  27 October 2026: Interested, Documents, Talking to Dispatch and Sent to
  Safety → `Qualified`; Hired → `Converted`; Lost → `Lost`. New Lead, Contacting
  and "Lost – Qualified (call back later)" send **nothing** — and a stage added
  in Bitrix later sends nothing until somebody maps it. **And every Facebook lead
  filed in the last seven days says `Lead` once** (23 November 2026), from the
  `leads` row itself, Bitrix record or not, timed when it was filed: Meta's CRM
  integration expects one raw-lead event per lead, and the qualified-leads
  optimisation needs it (migration 0110 lets such a row have no deal or stage).
  Once per lead per event (`meta_crm_events`); no name, phone or e-mail leaves;
  Bitrix is only read.
  Meta refuses events older than seven days, so a move older than that is not
  reported at all. **The owner enters, tests and saves the dataset ID and
  token in Settings → Facebook ↔ Bitrix** (`meta_crm_settings`, token
  encrypted; `META_CRM_DATASET_ID` / `META_CRM_CAPI_TOKEN` are only the
  fallback for a value never saved there). Test checks the token (`/me`) and
  that it can see the dataset (Dataset Quality API — Meta's "unknown ID / no
  events in 48 h" answer is a warning that still saves), sends one TEST event
  only when given an Events Manager test code and only as an exact copy of a
  Qualified that same dataset already received in the last 47 h (a test
  code does NOT keep an event out of ads; Meta refuses made-up leads), checks Bitrix's six stage
  ids and dry-runs a pass; Save unlocks only after a Test of the same values
  with no failure, and the server proves the token again by the same rule. Idle
  (`blocked`) while switched off there or while either value is missing
  everywhere. `docs/architecture/meta-crm-settings.md`. Guarded by
  `tests/metaCrmStageEvents.test.js`, `tests/metaCrmStageSync.test.js`,
  `tests/metaCrmEventsPg.test.js` and the `tests/metaCrmSettings*` suites.
- **Self-serve Page connect**: `/connect` in a leads group starts a
  session-token-gated OAuth flow; Page tokens are encrypted
  (`lib/security/facebookCrypto.js`).
- **Indeed leads no longer arrive.** The Gmail Apps Script intake
  (`POST /api/internal/indeed/lead`) was removed in November 2026 at the
  owner's decision; leads it recorded before then stay in `leads` with source
  `indeed`, and the Leads page still labels and filters them
  (`docs/ARCHIVED_FEATURES.md`).
- **Recruiter KPIs**: RingCentral call logs sync into `ringcentral_calls`. The
  targets are configurable defaults (`ringcentral_settings`): 2h30m of real talk
  time per day, 150 outbound calls/day, and calls shorter than 30s do not count
  as valuable. The score weights talk time 70% / outbound 30%. Public leaderboard
  at `/recruiters` exposes names and KPI numbers only — **never phone numbers**.
  Its totals are computed in SQL, and the answer is kept in the process until a
  call is written, a recruiter or the KPI settings change, or five minutes
  pass. A screen left polling costs the database nothing in between
  (`docs/brief/database-transfer.md`).

## Recruiter Assistant (the owner's own Telegram account, December 2026)

Third-party recruiters offer company drivers in Telegram groups and in private
chats with the **owner's own account**, which no bot can read. A Python child
(`recruiter-assistant/`) logs in as that account (a separate device), reads the
groups on a timer and the owner's recruiter folder at once, drops offers that
break a hard rule, asks Claude (the owner's choice of model, Sonnet by default)
what the owner would answer, and checks every draft against code guards (no
money above the owner's fee limit, no CPM above the ceiling, no card / SSN /
link). In **Shadow** each draft goes to the owner privately in the Wenze bot
and nothing is sent; in **Ask me first** a draft is sent only after the owner
presses ✅ under it, and only if the chat has not moved on meanwhile; in
**Auto** it sends by itself what it is at least 85% sure of (the owner's
setting), tells the owner each time, and asks ✅ for the rest. The
chats come from the owner's Telegram folders; the owner talks to it in plain
words on the page or in the Wenze bot, and a change it proposes is applied only
on the owner's ✅. It learns: a message with `/learn` at its start or end is a
lesson kept word for word and followed from then on (`/forget N` removes one),
and it is shown how the owner answered similar messages before, read from the
owner's own chats (never from what it sent itself). To save tokens it can
answer "cheapest first" (Haiku, then Sonnet, then Opus only when not sure), and
a trial shows what that would have done before it is switched on. The owner can
also command it in the chat to post a driver to HIRING ("take the CDL from the
chat with Ali and post it to hiring"): it reads the name from the CDL photo,
keeps the owner's caption template whole, posts pictures only, shows a preview and posts only
after ✅; "ask him the rest" becomes a message to the recruiter, also on ✅. It reads the chats it opened itself, answers what waited
for the owner in the last two hours when a chat is first read, and adds a
driver's phone that a recruiter sends later to the driver's HIRING card. In
the groups it reads the message a post replies to, never offers a post with a
red flag, asks the owner first about what the rules do not cover, opens one
chat per driver a day, and tells one "Needs you" per chat in 15 minutes. It sees
the recruiter's photos (a CDL, a medical card, a screenshot) and turns a fitting
driver's documents into a HIRING preview for the owner's ✅; it knows Safety's
answer for each posted driver; religion, origin and race never count; a second
model call checks every message before it can go out. Simple replies ("checking", "got you",
the price question) go by itself at 80% (70% after five ✅ in a row); Safety's
#Approved / #NotApproved goes back to the recruiter by itself (their private
chat, or the one group where they offered the driver; when it cannot tell which
driver, it waits for ✅); right after a HIRING post the recruiter is told
"checking with safety", unless the owner already said so; the owner's
answers are learned within minutes, his corrections are shown to the model,
and a weekly digest proposes rules for his ✅. In "Talk to the assistant" one
message may carry several settings and rules at once (one ✅ applies them all,
one bad item and none), and questions such as "what did Leo send today?",
"who is waiting on Safety?" or "today's report" are answered by reading only,
with no CDL number, date of birth, address or SSN in the answer. The owner's
words can send, skip or rewrite-and-send drafts waiting for ✅ (exact drafts
only, asked when unclear; a rewrite is checked again), and fix or delete a
message the app itself sent, after a preview and ✅ (never one he typed).
CDL and medical card photos he has from elsewhere (email, Facebook) can be sent
to the Wenze bot or attached on the page with "send to hiring, from April":
read, checked against the rules, previewed with ✅, then posted to HIRING from
his account; kept in memory only, one post per driver. It
skips a post that asks for a driver, keeps owner-operator offers and team lease
(never a solo lease or lease-to-own: in a chat, such a reply waits for the
owner's ✅), opens a recruiter he already talks to like any other (asking first
only when their last message waits for an answer or it may be the same driver),
sends at most 12 openings a day (Telegram limits accounts that send many cold
messages), and says "bro" only where the owner does; real cases are replayed before
every change. Off by default; working hours with catch-up when they open; a daily
dollar limit; settings and credentials on Settings → Recruiter Assistant
(super admins). Its HIRING posts, in a later stage, are what Safety Approvals
reads. Full rules: [`docs/architecture/recruiter-assistant.md`](../architecture/recruiter-assistant.md).

## Safety Approvals (the recruiting group)

- **The bot posts Safety's hire decisions**, one driver at a time, in the
  group's "approved / not approved" topic: **the driver's post as the
  recruiter sent it** (the CDL photos and the recruiter's words) with
  "✅ APPROVED by Aubrey" / "❌ NOT APPROVED by …" and Safety's reason under it.
  Safety's PSP / MVR / CLH files are not re-posted. A hashtag goes out about
  five seconds after it is written. A post Safety forwarded counts as the
  original recruiter's.
- **Safety marks a decision `#Approved` / `#NotApproved`** as a reply to the
  driver's post (the team's convention since 20 October 2026). A hashtag
  decides with **no model**; the driver is read off the post. The words alone
  ("approved", "not approved", "can / can't hire") still count and are read by a model, verified by
  `lib/safetyApprovals/reading.js` — **Claude, never a free model** (owner, 27
  November 2026, after a free model read a condition as APPROVED). Other Safety
  messages ("on it", "CLH sent") cost nothing. Only people ticked as Safety decide.
- **A condition is no decision.** Words with "if", "once", "unless", "pending"…
  ("PSP is clean, if CLH is clean we can hire") post nothing and ask nothing —
  the owner chose silence. A hashtag still decides.
- **Safety can answer the bot's post in plain words**: "not yet", "hold on
  with him" → the post is re-captioned WITHDRAWN (an edit, nothing sent) and
  the real decision, when it comes, is posted; "no, he has 3 accidents" →
  NOT APPROVED is posted. Claude reads it (the clear phrases need no model);
  a hashtag under the bot's post decides for the driver's post; "ok" / 👍 is
  left alone.
- **Nothing is lost, nothing is guessed.** A decision not written as a reply is
  matched to the posts the last six messages were about (a model may only pick
  one by label). In a team post the driver's name may stand before or after
  the hashtag. **Where the rules stop** (a team hashtag naming nobody, "but we
  can hire him"), **Claude reads the whole conversation** and decides, picking
  only drivers of the post and quoting Safety; the post says "🤖 Read by AI.
  Not right? Reply to this post." Only if Claude is unsure does the bot **ask
  Safety in General** — after three quiet minutes, once per message, and the
  question is deleted when the message turns out clear.
- **Who the post is about is read by rules** (`lib/safetyApprovals/postDetails.js`).
  Lines ABOUT the driver are never a driver: a possessive ("Matthew's
  referral"), a labelled field ("Referral: Ann Lee"), or words like referral,
  recruiter, status, consent, signed. Until November 2026 "Matthew's referral"
  read as a second driver, so one-driver cards looked like teams and every
  `#Approved` under them was asked about. A post that says it is a team ("team
  drivers", "(main)") is never decided as one driver; a name in small letters
  asks a model for the names (never the decision).
- Off by default; Settings → Safety Approvals cannot switch it on without a
  validated group, a topic and a Safety person. The group is moved from
  `driver` to `recruitment` so no driver feature acts on it. Captured messages
  are deleted after 60 days. See
  [`docs/architecture/safety-approvals.md`](../architecture/safety-approvals.md).

## Bitrix stage proposals (read in General, written in the Bitrix topic)

- **The bot follows each candidate's conversation in General** ("CLH sent",
  "CLEAN", "Approved") and, when it shows the candidate has reached a later
  stage of the Bitrix deal pipeline, **posts "move <driver> to <stage>?" with a
  Move / No button in the group's Bitrix topic** — since November 2026 never
  in General. Since 11 November 2026 that is **one card per driver**: the
  name, a link to the post, a short history and the open question — a new
  question moves the card to the bottom, an answer edits it; a conversation is
  read 10 minutes after its last message; an approval is never proposed as
  "Hired" (only words saying the driver was hired or arrived). Anyone in
  the group may press it; only then does the deal move (`crm.deal.update`),
  after it is read again — a deal moved by hand meanwhile is not moved. The
  owner's request, 20 October 2026; the topic, November 2026. With no topic
  saved nothing is posted and conversations wait (`blocked`).
- The deal is found by the phone a recruiter typed, else by first AND last
  name; two different people matching proposes nothing (said once in the
  topic). **With no open deal, the bot creates the contact and the deal
  itself** (November 2026) — only when the post names ONE driver (read by
  rules) with ONE phone, reusing the contact that holds that phone when its
  name agrees; the deal starts at "Sent to Safety" and the next
  stage is proposed as usual. Anything ambiguous (two contacts on the phone,
  another person's name on it, this name under another phone) or missing (a
  team, no phone, two phones) creates nothing: the recruiter who posted is
  asked once, in the topic, with the reason and a "search again" button. A
  creation is claimed in the database and each step recorded before its
  Bitrix call, so a retry, a timeout or the same driver posted twice never
  makes a second record (`hiring_stage_crm_records`).
- **Hiring deal names** (owner, 13–14 November 2026). A created deal and
  contact are named in **Safety's spelling and order**, read by rules from
  what Safety typed (never a model): "Goowin Leah Ann" posted + "LEAH GOODWIN
  APPROVED" → "Leah Ann Goodwin"; with no Safety match, the post's line as
  before. The deal is still FOUND by the post's words. A conversation that
  already has a deal — open or closed — **never creates another** and never
  asks for one (a closed one is one line on the card); a **rejected**
  candidate (Safety's `#NotApproved`, or a lost stage) with no deal gets
  nothing created. A deal titled **"No name"** (or empty, or digits) in a
  hiring pipeline — never the Board's DRIVER RELATION pipeline — is offered
  `✏️ Name in Bitrix: “No name” → “…”?` [✏️ Rename] [Keep as is]; only a press
  writes the TITLE (re-read first; refused if renamed meanwhile, closed, or
  moved out of the hiring pipeline since the offer) and a
  placeholder contact's NAME / LAST_NAME — never a real name.
- **Anybody can ask the bot for a lead** (owner, 14 November 2026 — the bot
  was missing leads). Reply to the lead's post in General with a message that
  mentions the bot: the post is read as it is NOW (people EDIT it to add a
  missing name or phone, then tag; a post sent while the bot was down is
  rebuilt from the reply), a minute later — and the contact and deal are
  created **without waiting for a stage**, a post with no replies included, a
  recruiter's earlier Skip overridden. Then the next stage is proposed as
  usual. The tag itself carries no data — its words are never read. In General
  the bot only reacts on the tag: 👀 accepted, then 👍 (a deal exists or a Move
  was proposed — ✅, which the owner asked for, is not a reaction Telegram lets
  a bot set) or 🤷 (a person is needed); the details ("Requested by …",
  created, already in Bitrix, why it could not create) are lines on the
  driver's card in the Bitrix topic. The creation is logged as the person who
  asked. Only in General, only a real reply, only a person, only with the
  feature on and a Bitrix topic saved.
- **On a tag, the CDL photo is read into Bitrix** (owner, 14 November 2026).
  When the tagged post has photos, a vision model reads what is printed on the
  CDL — name, date of birth, address, licence number, state, class, dates,
  endorsements, restrictions, sex, height, weight, eyes, hair — but ONLY a
  provider the owner chose for it in Settings → AI → Providers for one task
  ("only Claude", "Gemini, then Claude"; none chosen or the task switched off
  in AI Tasks: nothing is read). Every value is checked by type and dropped
  when it does not fit; an unsure answer writes nothing. The CDL's first and
  last name must be the post's typed name (or nothing is written); a post
  that names nobody may take the CDL's name to create the candidate. Values go
  to the Bitrix fields the owner mapped (Settings → Safety Approvals → 6) —
  one update per record, never over a filled field — and the rest into one
  comment on the deal, "CDL (read by …)". No value is kept in Wenze, logged or
  posted in Telegram: the card says "🪪 CDL read (Claude): 9 items written to
  Bitrix, 3 in a comment" or why not. See
  [`docs/architecture/hiring-cdl-reading.md`](../architecture/hiring-cdl-reading.md).
- A model picks the stage by meaning; `lib/hiringStages/proposal.js` keeps only
  a stage of that pipeline, forward of where the deal is (or a lost stage),
  quoting words somebody wrote. SSNs, birth dates, licence numbers and phones
  are removed before the text is sent; no photo is (the CDL reading above
  sends the photos, and only those, on a person's tag).
- Off by default (Settings → Safety Approvals → 5, needs Safety Approvals on
  and a saved, tested Bitrix topic). Proposals, creation records, notices and
  rename offers are deleted after 60 days. See
  [`docs/architecture/hiring-stage-proposals.md`](../architecture/hiring-stage-proposals.md).
