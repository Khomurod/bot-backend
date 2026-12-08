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
| 1 (this) | `off` | Nothing. The worker process is not started. |
| 1 (this) | `shadow` | Read the watched chats, decide, and tell the owner what it **would** send. Sends nothing to anybody else. |
| 3 (later) | `ask` | The same draft goes to the owner with ✅ / ✖; only the owner's ✅ sends it. |
| 4 (later) | `auto` | Sends by itself within the hard limits below. |

`ask` and `auto` are in the table's CHECK so a later stage needs no migration,
but **the settings rules refuse them until that stage is built**, and the
stage-1 worker contains no code that can send, forward, edit or delete a
Telegram message (`recruiter-assistant/test_read_only.py` scans its source).

## The shape: hands in Python, settings and records in the hub

```
Telegram (owner's account)
      ▲ read only in stage 1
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

All chat ids, the folder and the owner's rules are **settings, not code**: this
repository is public, so no recruiter group, hiring rule or style sample is
written in the source, the tests or this document.

- **Instant:** private chats in one Telegram folder (`watch_folder_id`) and the
  extra chats in `watch_chat_ids`. Messages are grouped per chat and handled
  when the chat has been quiet for a few seconds (a person types in bursts).
- **Every `scan_interval_minutes`:** the groups in `scan_chat_ids`, from the
  cursor onwards.
- **First sight of a chat sets its cursor to the newest message**, so turning
  the feature on never answers history. Every chat it reads is given its
  cursor when the worker starts and on each folder refresh (every ten
  minutes), so the first message in a chat just added to the folder is new,
  not history.
- **Schedule** (owner: every day 06:00-21:00 Central by default). Outside the
  window nothing is decided and no cursor moves. When the window opens, the
  worker reads every watched chat from its cursor and handles what came in
  overnight (owner, 8 December 2026: "answer them at 6:00").
- **A chat is answered only when the recruiter's message is the newest one in
  it.** If the owner already answered (at night, or while paused),
  there is nothing to do. This one rule is what makes catch-up and pause safe.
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
   with one action from a closed list: `reply`, `post_hiring`, `ask_owner`,
   `silent`. Anything else, unparseable output or a refusal becomes
   `ask_owner`. Low confidence becomes `ask_owner`.
3. **Guards, no model** (`recruiter-assistant/guards.py`), on every message it
   would send: at most three short messages; no dollar amount above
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

## Records and retention

- `recruiter_assistant_events`: one row per decision (or skip), with the
  action, the draft, the reason, the model and its cost. Kept 90 days
  (`services/operations/dataRetention.js`).
- `recruiter_assistant_cursors`: the newest message handled per chat. Only ever
  moves forward.

## Not in stage 1

Sending anything, ✅ / ✖ buttons on drafts, posting to HIRING, forwarding a
recruiter's post, `mark_as_unread`, an hourly send cap. Each arrives with the
stage that needs it, behind its own mode.
