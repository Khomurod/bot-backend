# Recruiter Assistant: the owner's Telegram account, talking to third-party recruiters

**Read this before changing anything under `recruiter-assistant/`,
`services/recruiterAssistant/`, `database/recruiterAssistant/`,
`lib/recruiterAssistant/` or `server/routes/settings/recruiterAssistant*`.**

Related: [`control-channel.md`](control-channel.md) (who the bot obeys),
[`app-secrets.md`](app-secrets.md) (why credentials are encrypted only under
`INTEGRATION_SECRET_KEY`), [`safety-approvals.md`](safety-approvals.md) (it
reads the same HIRING group this feature will post to in a later stage).

---

## What it is for (owner, December 2026)

The owner hires company drivers through third-party recruiters on Telegram.
Their offers arrive in recruiter groups and in private chats with the owner's
**own Telegram account** (not a bot). Until December 2026 a Claude Code session
on the owner's computer watched those chats, answered in the owner's style and
posted a driver's documents to HIRING for Safety. That ran on the owner's Claude
subscription and on one computer. This feature moves the same work onto the
server, on an Anthropic API key, with settings the owner controls.

A Telegram **bot cannot do this**: it cannot write to a person first and cannot
see the owner's private chats. So the feature logs in as the owner's account
(a separate Telegram device), which nothing else in this repository does.

## Stages, and what each may do

| Stage | Mode | What it may do |
|---|---|---|
| 1 | `off` | Nothing. The worker process is not started. |
| 1 | `shadow` | Read the watched chats, decide, and tell the owner what it **would** send. Sends nothing to anybody else. |
| 3 | `ask` | The same draft goes to the owner with ✅ / ✖; only the owner's ✅ sends it (below). |
| C | `ask` | Also acts elsewhere on the owner's standing orders: send to / forward to the chats and contacts the owner allowed (below). |
| 4 | `auto` | Sends by itself what the model is at least `auto_min_confidence`% sure of (default 85), within the hard limits below; everything else waits for ✅ as in `ask` (below). |

Only `recruiter-assistant/sender.py`
can write to Telegram, and only these things: send a text message (also as a
reply to one message), forward messages, send an album of photos already in
Telegram (by reference) or that the owner gave it (from memory; the owner's HIRING
command), mark a chat unread, an edit adding a driver's phone to the owner's own
HIRING card (below), and an edit or a delete of a message the app itself sent, on
✅ under its preview (`recruiter-assistant-talk.md`). Nothing else is edited,
deleted, pinned or read-acknowledged; only the outbox calls the sender
(`recruiter-assistant/test_read_only.py` scans the source for all of it).

## The shape: hands in Python, settings and records in the hub

```
Telegram (owner's account)
      ▲ reads; writes only what the owner approved (sender.py)
recruiter-assistant/  (Python child of index.js, Telethon + Anthropic SDK)
      │  internal HTTP, 127.0.0.1 only, per-boot token
      ▼
hub (Node): /api/internal/recruiter-assistant/*  →  Postgres tables
      │                                              ▲
      ├─ private message to the owner (Wenze bot)    │
      └─ Settings → Recruiter Assistant (admin) ─────┘
```

- **The worker has no database access**, like the leads worker: everything it
  keeps (cursors, decisions, spend) goes through the hub's internal routes.
- **It is isolated on purpose** (owner, 8 December 2026: "keep it a little
  isolated"). Its own folder, its own tables (`recruiter_assistant_*`), its own
  page, its own credentials. A crash of the worker never touches the hub: it is
  supervised with the same backoff and circuit breaker as the leads worker.
- **The child gets a minimal environment**, not the hub's `process.env`:
  `PATH`, the Python variables, and the `RA_*` names it needs. It never sees
  `BOT_TOKEN`, `DATABASE_URL` or any other deployment secret.
- **The internal routes** accept a request only from the loopback address and
  only with the token the hub generated when it spawned this worker
  (`crypto.timingSafeEqual`). A new spawn makes a new token.

## Credentials

Four values, entered on Settings → Recruiter Assistant, **write-only**:

| Value | What it is |
|---|---|
| Telegram API ID / API hash | The app credentials from my.telegram.org |
| Telegram session | A Telethon `StringSession` for a NEW login of the owner's account, made once with `recruiter-assistant/login.py` on the owner's computer |
| Anthropic API key | A key the owner creates for this feature (its own spend line in the Anthropic Console) |

- Encrypted with `lib/security/sharedIntegrationCrypto.js` **only under
  `INTEGRATION_SECRET_KEY`**, never its `DATABASE_URL` fallback (the rule of
  `app-secrets.md`). Without that key the page stores nothing and says so.
- Never returned, logged or audited: the page shows "set" / "not set" and, for
  the Anthropic key, its last four characters.
- Passed to the worker only in its spawn environment. Saving a credential
  restarts the worker.
- **One session, one place.** The session string must never run on two
  machines at once (Telegram may revoke it as `AuthKeyDuplicated`). The login
  helper makes a new device login; the owner's computer does not keep using it.

## Where it reads, and when

**The chats come from the owner's Telegram folders** (owner, 8 December 2026;
migration 0117), not from ids typed into the admin:

- `scan_folder_id`: a folder of recruiter groups (for example "Driver offers").
  Every GROUP in it is scanned for driver offers on the timer; a person in it
  is ignored there. A new group is added by putting it in the folder.
- `watch_folder_id`: the folder of recruiters the owner talks with ("3rd
  parties"). Every chat in it is read the moment a message arrives.
- The folders are read again every ten minutes and on "Refresh", so a chat put
  in a folder is read within minutes. A folder made of rules ("all groups")
  lists no chats by name and reads as empty.
- `scan_chat_ids` / `watch_chat_ids` stay for a chat that belongs in no folder
  (the page keeps them under "More").
- **Who is logged in and which folders exist** (`telegram_info`) is reported by
  the worker, or by a one-shot `--probe` run when the login is saved or
  "Refresh" is pressed while the worker is not running. The page then offers the
  folders by NAME. The logged-in account becomes the owner when none is saved;
  it still has to be reached by the test message. **One connection per login at
  a time:** no probe while the worker runs (the worker is asked instead), and
  the worker is not started while a probe has the login.

No folder, chat id, hiring rule or style sample is written in the source, the
tests or this document: this repository is public. They are settings.

The other rules:

- **Instant:** the chats of the watch folder and `watch_chat_ids`. Messages are
  grouped per chat and handled when the chat has been quiet for a few seconds
  (a person types in bursts). In a group, only [what is for the owner](recruiter-assistant-chat.md).
- **Every `scan_interval_minutes`:** the groups of the scan folder and
  `scan_chat_ids`, everything from the cursor onwards.
- **First sight of a chat sets its cursor to the newest message**, so turning
  the feature on never answers history, **except what still waits for the
  owner from the last two hours** (`recruiter-assistant/catchup.py`, owner
  8 December 2026): the other side's messages after the owner's last one, sent
  within two hours, are answered as new. Every chat it reads is given its
  cursor when the worker starts, on each folder refresh (every ten minutes),
  and on the next tick for a chat it opened itself, so a chat added to the
  folder by hand is answered, not skipped.
- **Chats it opened itself are read like the folder** (migration 0124): when an
  opening message to a post's author goes out, the worker reads that private
  chat at once (starting after its own last message), and the hub keeps it in
  `recruiter_assistant_opened_chats`, so it is read for 30 days after the last
  opening, across restarts. The owner's Telegram folders are never edited.
  The page shows how many there are. (Until 8 December 2026 their replies were
  never read.)
- **A scan offers only picks it is sure of:** a post the model picked with less
  than 70% confidence is counted in the scan's summary and not offered. A pick
  with a red flag is never offered, the message a post replies to is read with
  it, a pick outside the owner's rules waits for ✅, one driver gets one opening
  a day, and one chat one "Needs you" in 15 minutes:
  [recruiter-assistant-scans.md](recruiter-assistant-scans.md).
- **Schedule** (owner: every day 06:00-21:00 Central by default). Outside the
  window nothing is decided and no cursor moves. When the window opens, the
  worker reads every watched chat from its cursor and handles what came in
  overnight (owner, 8 December 2026: "answer them at 6:00").
- **A chat is answered only when the recruiter's message is the newest one in it** (what makes catch-up and
  pause safe). **One that failed is tried every minute** (28 December 2026), after ten tries the owner is
  told; once an hour a message Telegram never reported is looked for (`pipeline.py`, `_try_chat`, `_sweep`).
- **Pause** (`/recruiter` in the Wenze bot, or the page) stops deciding; it
  keeps the mode, so Resume returns to it.

## Deciding: rules first, the model second, rules again

1. **Pre-filter, no model** (`recruiter-assistant/prefilter.py`): a post that
   names lease / owner-operator, W2, fixed pay, a percentage above the limit,
   an open SAP program, Amazon loads, a passenger or a pet, more than the CPM
   ceiling, less than the minimum experience or more than the age limit is
   dropped before anything is paid for.
2. **The model** (the owner's choice of Claude model, Sonnet by default) gets
   the owner's rules text and the chat, and must answer in a fixed JSON shape
   with one action from a closed list: `reply`, `ask_owner`, `silent`.
   Anything else, unparseable output or a refusal becomes `ask_owner`.
   Low confidence holds the draft for the owner's ✅. A forward is marked as one,
   with whose words it copies (8 December 2026: the opening's forwarded post
   was read as the owner's own offer, and the recruiter's CDL photos as a puzzle).
3. **Guards, no model** (`recruiter-assistant/guards.py`), on every message it
   would send: at most three short messages (more are joined); no dollar amount above
   `max_fee_usd` (the recruiter's fee the owner lets it agree to on its own;
   0, the default, means no amount at all and a fee is only ever answered
   "checking"); no CPM above the ceiling; nothing that looks like a card
   number, an SSN or a password; no link. A failed guard turns the decision
   into `ask_owner` with the reason.

The limits (CPM ceiling, highest percentage of gross, minimum experience, age
limit, highest fee) are settings, checked by code whatever the rules text says.
The owner's rules change (December 2026 alone: percentage pay up to 30%, age
limit 60, fees up to $700 agreed without asking), and each change is one field
on the page, not a release.
4. In `shadow` the result is recorded and, when `notify_drafts` is on, sent to
   the owner privately: the chat, the recruiter's words, what it would send and
   why.

## Money

- Each model call's token usage is priced (`recruiter-assistant/pricing.py`)
  and recorded with the decision. Today's spend is the sum since midnight in
  the settings' time zone.
- **At the daily limit (owner: $5, changeable) the worker stops calling the
  model until tomorrow** and tells the owner once. The pre-filter keeps working.
- The price table is in code and dated; a model missing from it is priced at
  the most expensive known rate, so an unknown model can only overstate spend.

## Owner control in Telegram

- `/recruiter` in the Wenze bot's private chat shows the status (mode, paused,
  schedule, today's spend, worker state) with Pause / Resume buttons.
- Obeyed only from `owner_telegram_id`, in a private chat (numeric id, never a
  username; `control-channel.md` rule 2). Anyone else gets nothing.
- The owner must have pressed Start on the Wenze bot; the page's "Send test
  message" proves it and is required before the mode can leave `off`.

## Talking to the assistant (migration 0118)

The owner, 8 December 2026: "a box where I can write my commands, like the one
I have with Claude; I do not want to change code for every new idea."

- **Where:** the "Talk to the assistant" box on the settings page, and plain
  words to the Wenze bot in the private chat (only from `owner_telegram_id`,
  once reached by the test message; a `/command`, anyone else and any group
  fall through to the other handlers). `/recruiter` also has mode buttons.
- **How:** the message is stored (`recruiter_assistant_messages`) and the worker
  is woken: it waits on `GET /inbox` (a long poll of up to 25 seconds), so an
  answer starts at once without asking the database every few seconds. The
  worker gives the model the state of things (settings, folders, the last
  decisions, the day's spend, the recent conversation; never a credential) and
  answers in the owner's language. With the worker not running, the owner is
  told so at once, in words. Each answer's cost counts toward the daily limit.
- **Changes are proposals, applied only on the owner's ✅** (✅ Apply / ✖ Cancel
  under the answer, in the bot or on the page). What a proposal may change is a
  closed list (`lib/recruiterAssistant/proposals.js`): the settings the page
  has (each value checked exactly as a save from the page), a standing order
  ADDED to the rules under "Standing orders from the owner", or one exact piece
  of the rules replaced. Never the credentials, never the owner, never mode
  `auto`. A proposal is decided once (a conditional UPDATE) and expires after a
  day. A change that no longer passes the checks when ✅ is pressed is not
  applied, and the owner is told why.
- **Several changes at once, and questions answered by reading** (11 December
  2026): `docs/architecture/recruiter-assistant-talk.md`.

## Records and retention

- `recruiter_assistant_events`: one row per decision (or skip), with the
  action, the draft, the reason, the model and its cost, and (stage 3) its
  `status` on the way to Telegram. Kept 90 days
  (`services/operations/dataRetention.js`).
- `recruiter_assistant_cursors`: the newest message handled per chat. Only ever
  moves forward.
- `recruiter_assistant_messages`: the owner's conversation with the assistant
  and its proposals. Kept 90 days.
- `recruiter_assistant_lessons`: the owner's /learn lessons, kept until removed.
  `recruiter_assistant_examples`: the owner's past answers, kept a year.

## Stage 3: "Ask me first" (migration 0116)

The owner, 8 December 2026: between Shadow and Auto, a mode where a draft is
sent only after the owner's ✅ on it.

- **Which drafts ask:** a `reply` with messages, in mode `ask` (a reply in a
  chat, or an opening message to a post's author from a scan). It is sent to
  the owner whatever `notify_drafts` says, with ✅ Send / ✖ Skip, and only a
  draft whose notice actually arrived can wait (`awaiting`); one that did not
  stays `recorded`, which is never sent. **Posting to HIRING never asks yet**:
  the notice says to post it by hand.
- **A draft's life is one `status` column**, and every move is a conditional
  UPDATE (`database/recruiterAssistant/approvals.js`), so a double press, a
  redelivered callback or a retried worker request changes nothing twice:
  `awaiting → approved | rejected | expired`, `approved → sending` (one claim
  by the worker), `sending → sent | failed | stale`.
- **Who may press:** only `owner_telegram_id`, in the private chat, on the very
  message the draft was shown in (`owner_message_id`). Anyone else: nothing.
- **Too late is too late:** a draft not answered within `approval_minutes`
  (default 120), or approved but not picked up within that time (the worker
  was off), expires. A claim a stopped worker left for 15 minutes comes back as
  `failed`, never as sendable: it is unknown whether it went out.
- **Waiting drafts, one live draft per chat, and what HIRING already has**
  (9 December 2026): [recruiter-assistant-drafts.md](recruiter-assistant-drafts.md). Pictures the model
  sees, HIRING posts from the chat, Safety's answers, the pre-send check (11 December 2026):
  [recruiter-assistant-chat.md](recruiter-assistant-chat.md); trust by reply type, Safety's answers
  relayed, learning at once, the weekly digest: [recruiter-assistant-trust.md](recruiter-assistant-trust.md).
- **One last look before sending** (`recruiter-assistant/outbox.py`): a reply
  is sent only if the chat's newest message is still the recruiter's message it
  answers; if the owner answered meanwhile, or the recruiter wrote again, it is
  `stale` and nothing is sent (the new message gets its own draft). An opening
  message goes to the post's author: the first message, the forwarded post,
  then the rest.
- **Pacing and a cap:** a few seconds between messages; at most
  `hourly_send_cap` drafts sent per hour (default 20); the worker asks for
  approved drafts every 10 seconds, only in mode `ask` and not paused.
- **After sending, the chat is marked unread**, so the owner still sees it as
  new in the Telegram app (the owner's rule since 3 December 2026).
- **The owner's notice says what happened:** the draft stays, the buttons go,
  one line is added: approved, skipped, too late, sent, not sent and why, or
  "the chat moved on". A failure is never retried by itself.

## Stage C: acting elsewhere, on the owner's standing orders (migration 0119)

The owner, 8 December 2026: "after Safety approves a driver, send the driver's
card from my account to the dispatch manager; I give his Telegram id; no new
code for that."

- Besides answering in the chat it reads, a decision may carry up to five
  `actions`: **send** 1 to 3 messages to another chat, or **forward** messages
  (an album stays an album) to one of the owner's contacts. A driver goes to
  HIRING only through the preview (recruiter-assistant-chat.md); words sent to
  HIRING, and a forward out of it, always wait for ✅.
- **Who may receive** is checked in code, never left to the model: the chats
  of the two folders, `watch_chat_ids` / `scan_chat_ids`, the chat being
  answered, and the owner's `contacts` (`[{name, chatId}]`, edited on the page
  or by a ✅ on a chat proposal). A contact name is turned into its id; any
  other recipient turns the decision into `ask_owner` before it is recorded,
  and "@username" is resolved and checked again right before sending. A forward
  comes only from this chat or HIRING, never to a recruiter (`recipients.py`).
- **Every text it would send passes the guards** (no money above the fee limit,
  no CPM above the ceiling, no card / SSN / code / link); one failed action
  holds the whole decision for the owner.
- In "Ask me first" the whole decision waits for one ✅ and the outbox does it
  in order; a failure names the step it stopped at. The owner's standing
  orders (`rules_append` from the chat) say when to do what.

## Learning (migration 0120)

The owner, 8 December 2026: "it must learn from my past chats, and when I write
/learn at the start or the end of a text, it learns that, or stops making the
mistake I noticed; in the Telegram bot and in the app."

- **Lessons:** a message to the assistant (page chat box or the Wenze bot) that
  starts or ends with `/learn` is a lesson (`lib/recruiterAssistant/learn.js`).
  It is kept **word for word** in `recruiter_assistant_lessons` (no model
  rewrites it) and answered at once by the hub, with the worker running or
  not; it needs no ✅, since writing `/learn` is the owner's decision. In the
  bot, a lesson sent as a reply to one of the assistant's messages (a draft)
  keeps that message's text as its context. `/learn` alone lists the lessons;
  `/forget N` (or Remove on the page) switches one off. Only the verified
  owner in the bot, or a super administrator on the page.
- **How a lesson acts:** the hub builds one block of the active lessons,
  oldest first, and the worker reads it with its settings (within a minute),
  right after the owner's rules in the cached system block. The model is told
  a newer lesson wins over an older one and over the rules; the hard limits and
  guards still win over everything. The owner's chat model sees the lessons too.
  ✖ Skip on a draft says how to teach it.
- **The owner's own past answers:** the worker (`recruiter-assistant/learner.py`,
  `examples.py`) reads the watched chats, 90 days back at start and then the
  last two days once a day, and finds each run of the owner's messages that
  answers a run of somebody else's (in a group, only an answer that replies to
  a message). It leaves out forwards, an answer more than a day later, the last
  15 minutes, and **every message the assistant itself sent**: the outbox
  reports their ids with each result (`recruiter_assistant_events.sent_message_ids`)
  and the worker skips them. A send that fails halfway may not report the
  messages it already sent; and messages sent from the owner's account by
  earlier automations cannot be told apart from the owner's. Pairs go to the
  hub (`POST /examples`, checked one by one) and are kept once each
  (`UNIQUE (chat_id, owner_message_id)`), a year by when they were said.
- **How past answers act:** with every chat decision the model is shown up to
  four of the owner's past answers whose recruiter side shares the most telling
  words with the new messages (none from what the chat itself already shows),
  inside `<examples>`, as data: it answers the way the owner does, but the
  rules, lessons and limits win. Reading leaves unread counters as they were;
  learning writes nothing to Telegram.

## Stage 4: "Auto" (migration 0121)

The owner, 8 December 2026: "full auto; when it is not sure (below 85%), it
asks me with ✅".

- **The hub decides, from the model's own confidence** (0 to 100, reported
  with every chat decision and every scan match; the worker already turns
  anything under 70% into a question to the owner). In mode `auto` a decision
  that would send something is **approved without ✅** when its confidence is
  at least `auto_min_confidence` (the owner's setting, 70 to 100, default 85)
  and the guards held nothing (`lib/recruiterAssistant/messages.js` →
  `sendPlan`). Anything less, a decision without a confidence, and anything
  held, waits for ✅ exactly as in `ask`, and the notice says why ("sure: 78%,
  it needs 85%"). A question to the owner (`ask_owner`) is never sent.
- **The owner is told every time:** a notice "sending by itself" with how sure
  it was, no buttons, whatever `notify_drafts` says; it gets the same status
  line as any draft (sent, not sent and why, the chat moved on). A notice that
  did not arrive does not hold the send back (that is what Auto means); the
  row says `auto_approved` for good, also on the page.
- **Everything else is stage 3's:** `recorded → approved` is one conditional
  UPDATE (`approveAutomatically`), then the same claim, the last look at the
  chat (a stale reply is not sent), the hourly cap, pacing, unread mark, the
  allowed recipients checked twice, and the expiry of an approval no worker
  picked up in time.
- **Kill switches:** Pause (page, `/recruiter`) or Off: nothing approved is
  handed to the worker, and what waits expires. `/recruiter` has an ⚡ Auto
  button; the owner's chat may propose Auto, applied only on ✅.

## Model cascade (migration 0122)

The owner, 8 December 2026: "so that we simply do not waste tokens".

- **The model setting may be `cascade`** ("Cheapest first"): every chat
  decision and every scan goes to Haiku first, then Sonnet, then Opus, and
  stops at the first answer that stands (`recruiter-assistant/cascade.py`,
  `asking.py`). An answer stands when the model is at least
  `auto_min_confidence` sure (the Auto bar) and it is not a question to the
  owner. **Every tier's answer passes the same code guards** before it counts,
  so a draft the guards hold goes up a tier, never out.
- **Haiku never settles high stakes:** money in the draft, posting to HIRING,
  acting elsewhere, a refusal or Safety's verdict go to Sonnet at least; when
  the recruiter's new messages name money, Haiku is skipped. A scan stands
  when every pick is sure enough; Haiku's "nothing fits" stands (the code
  pre-filter already dropped the obvious ones), which can miss a driver Sonnet
  would have picked.
- **Money:** every call is charged to the day as it happens and the daily
  limit is checked before each stronger tier; at the limit the last answer is
  used (an unsure one waits for ✅). Each model has its own prompt cache, so
  going up a tier pays that model's prompt once, then it is cached.
- **The owner's chat** with the assistant never runs the cascade: it uses Sonnet.
- **Recorded:** each event keeps its `tiers` (model, choice, confidence, cost),
  `model` is the last model asked and `cost_usd` the whole decision.
- **Trial before switching** (`cascade_trial`, off by default): with one model
  chosen, Haiku is also asked on every decision and only RECORDED (`trial`:
  would it have settled alone, did it choose the same, what it cost; nothing it
  says is sent; its cost counts toward the day). The page's "What the models
  cost" card shows the last 7 days: decisions and cost per model, where the
  cascade settled, and the trial's estimate (Haiku, plus the chosen model only
  where Haiku would not have settled; Opus not counted).

## Telegram commands, phase 1: the owner's HIRING post (migration 0123)

The owner, 8 December 2026: "it should do the Telegram commands, like you do:
take this CDL from this chat and send it to hiring; very carefully".

- **Where:** the owner writes in the page chat box or to the Wenze bot (a reply
  to one of the assistant's messages keeps that message as context). The
  owner's chat model hands a HIRING request, or (9 December 2026) a request to
  write to a recruiter ("ask the rest"), to `recruiter-assistant/tasks.py`. A
  message to a recruiter is a draft (`propose_message`, 1 to 3 messages, the
  guards apply) that waits for ✅ in every mode and then goes out whoever wrote
  last, only to a chat the owner allowed. The owner's chat answers in 1 to 3
  lines, in English when the owner writes in Latin letters.
- **The owner's template, whole** (9 December 2026): the name and birth year
  are read from the CDL, and the years from the CDL-A original issue date on the
  MVR or CDL when nobody gave them (`look_at_documents`: photos, image files and
  PDFs in memory only; the birth year only checks the age limit and is kept
  nowhere). Every caption line is always there: a missing CPM is the standard
  80 CPM, missing years say "? yrs", each said in the preview; a HIRING command
  never turns into a message to the recruiter (talk doc, 11 December 2026).
  The post is one album of PICTURES (an image sent as a file goes as a photo):
  CDL front, back, the other cards; never a PDF (Safety pulls the MVR and PSP).
  Without a HIRING chat on the page only the post is refused. A driver paid a
  percentage of gross gets it in the pay line ("Company driver - 30%", within
  the settings' limit). A link whose preview shows a picture ("[link photo]",
  for example a CDL in a channel post) counts as a document and is posted as a
  photo; the chat model is told the CDL has arrived.
- **Planning:** Opus, with READ-ONLY tools limited to the chats of the owner's
  two folders (list them, read one, search one). What chats say comes back as
  quoted data; only the owner's words are instructions. It ends with one of
  `propose_hiring_post` (facts only), `ask_owner` (2 to 5 options, shown as
  buttons on the page and in the bot, answered once, by the owner) or
  `cannot_do`. At most 8 turns; its cost counts toward the daily limit.
- **Built and checked in code** (`hiring.py`, again in the hub): the source is
  a chat it reads; every message is in that chat and is a photo, video or file,
  at most 10; the name is letters only; under the minimum years is refused; a CPM
  or percentage above the owner's limit is a warning on the preview, never a refusal.
  The caption is the owner's fixed template, and its only link is "3rd party's
  referral" to the recruiter's own profile, built from the resolved account.
  The destination is `hiring_chat_id` from the page (a test group first) and
  the reply under the post is the owner's `hiring_tag_text`. Photos and files
  go as two posts (Telegram does not mix them in one album).
- **Preview with ✅, always:** the hub shows the owner the thumbnails (read
  into memory only, never stored), then the exact caption as a reader sees it
  (derived from the caption that is sent), the chats with names and ids, the
  message numbers, the reply under it and the command, with ✅ Send / ✖ Skip.
  A command never sends by itself (not in Auto either) and does nothing in
  Shadow.
- **Sending** (`outbox.py`, `sender.py`): the album by reference, the caption
  on the first item, then the tag as a reply under it, the chat marked unread.
  When Telegram gives no answer, the HIRING chat is read again first: a post
  that is there counts as posted (and gets its tag); one that is not is
  reported failed with "look in HIRING before asking again". Nothing is retried
  by itself, so no post goes out twice.
- **Audit:** the event row (source `command`) keeps the command, the post as
  previewed, the owner's press and what happened; never a picture.

## Adding a phone to a HIRING card (8 December 2026)

The owner: "when the recruiter sends the driver's phone number later, edit the
driver's card in hiring and add the number".

- The model says only "this is the phone of driver X" (`driver_phone` in the
  chat answer). Code does the rest (`recruiter-assistant/phones.py`):
  - the number must be a US number and is written "(313) 555-0142";
  - only a phone in the recruiter's NEW messages counts (9 December 2026: one
    phone was proposed again with every later message of the chat);
  - the card is the owner's own post in the HIRING chat set on the page, in
    the card shape, whose "3rd party's referral" link points to this
    recruiter, and whose name is the driver's name from the message (the
    newest such card); never a card without the name (the same day the phone
    went to another driver's card, the only one left without a phone);
  - that card has a phone already: nothing is done and nothing is asked;
  - no name, no card with it, or no HIRING chat set: the owner is asked
    instead, with the number.
- It is an action like any other: in Auto it is done by itself when the
  decision is sure enough, otherwise it waits for ✅; the notice says
  "add the phone ... to the HIRING card #id (NAME)". The hub accepts it only
  for the HIRING chat on the page and only in that form.
- At sending, the card is read again: not the owner's, not a card, a phone
  already there, or changed: nothing is edited and the owner is told. The
  only change is one line after the driver's name; no other text moves.
  Whether the Bitrix step reads the edited card again is not covered here.
