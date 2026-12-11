# Recruiter Assistant: earned trust, Safety's answers relayed, learning at once (11 December 2026)

Part of [the Recruiter Assistant](recruiter-assistant.md). The owner approved this batch on 11
December 2026 ("Yes, next batch"), from the bot chat of 8-10 December: 40 replies went by themselves
(all at 85%+); none of the 16 drafts at 80-84% was approved by itself, though 8 of the 12 real ones
were right ("how much are you selling him for?", "got you", "checking", "the newest we have 2023
FRHT"). Migration 0127 keeps the new state; no new setting.

## How sure a reply must be, by type (`lib/recruiterAssistant/trust.js`)

- The chat model names each reply's type (`reply_type`): the price question, "got you" / greeting,
  "checking", the truck year, a request for documents, or money, terms, a decline, HIRING, other.
- In mode Auto a **simple** reply (the first five) goes by itself at **80%**. The hub checks the words
  too: two short messages at most, no number but a truck year, nothing about pay, fees, lease,
  declines, Safety, MVR/PSP/Clearinghouse, a start or a drug test. The hub marks the draft itself
  (`auto_min`); a worker cannot.
- **Earned trust:** after **5** drafts of one simple type approved with ✅ in a row, that type goes
  by itself at **70%**. A ✖ on one, or the owner answering a chat differently from its draft (a
  correction, below), puts it back to 0. `/recruiter` shows the counts in mode Auto.
- Everything else keeps the owner's `autoMinConfidence` (85) or ✅. The guards and the pre-send
  check still hold any draft whatever its type; nothing here raises a bar.

## Safety's answer to the recruiter (`recruiter-assistant/safety_relay.py`)

- A new message in the HIRING chat set on the page, replying to a card the owner posted (or to the
  owner's tag under it), from one of the **Safety people ticked in Safety Approvals** (the hub hands
  their ids to the worker with its settings; dispatch or another recruiter under a card is not
  Safety; never a bot, never an empty album item). When that list cannot be read or is empty, a
  relay waits for the owner's ✅ and never goes by itself. `#Approved` sends
  "gtg by safety bro", `#NotApproved` "sorry bro, declined by safety". Fixed words, no model, never
  the reason or anything from the MVR, PSP or Clearinghouse. "bro" only where the owner says it
  himself in that chat (courtesy.py), so never to a woman or someone unknown.
- A question (old CDL, accident report, Clearinghouse consent, phone): the model (Sonnet, effort
  low) writes the ask; the usual certainty rules apply. A drug test or a start date is the owner's:
  he is told, nothing is drafted.
- The chat (`relay_source.py`): the app's own record of where it built the post (hub
  `GET /hiring-source`, by the card it put in HIRING); otherwise the card's "3rd party's referral"
  person: their private chat when it is watched, or else the watched groups where they wrote in the
  48 hours before the card was posted (read with `messages_from`, that person's messages only).
  Exactly one such group is the chat; none or several, and the owner is told why (also when the
  profile on the card no longer exists). It replies to the recruiter's message about the driver, so
  it is clear which one.
- Sure (may go by itself) when the person typed the driver's last name there, or when, in those 48
  hours, they sent exactly one batch of papers there (an album, or photos and files less than ~10
  minutes apart) and no other card of theirs was posted from 48 hours before this card until Safety
  answered; it then replies to the batch's first photo. Anything else waits for ✅ (11 December 2026:
  a recruiter who sends several drivers a day stays on ✅; one who sent one album is sure).
- Once per answer (its event key); never when the owner already wrote in that chat after Safety
  answered (also checked again just before sending); the pre-send check reads it. The HIRING chat's
  cursor starts at its newest message, so older answers are never relayed. Read when a HIRING message
  arrives (20 seconds later, for an album) and every 5 minutes.

## Learning at once and corrections (`learner.py`, `services/recruiterAssistant/learning.js`)

- When the owner writes in a watched chat, that chat is read again at the next 10-minute pass (two
  days back), so his answer becomes a pair within minutes. The daily pass stays as the backfill. The
  same exclusions: messages the assistant sent, forwards, and answers from the last 15 minutes (read
  at the next pass).
- **Corrections:** when a new pair's chat had a draft of the app that was not sent (recorded,
  waiting, too late, moved on or skipped) in the 3 hours before, and the owner's answer shares less
  than half its words with it, {what they wrote, the draft, the owner's answer} is kept. The two most
  similar go into the chat prompt as "The owner corrected you here". Only answers of the last two
  weeks are checked.
- Word matching drops Uzbek's o' / o‘ / oʻ marks inside a word ("to'g'ri" = "togri"). No embeddings.

## The weekly digest (`recruiter-assistant/weekly.py`, `services/recruiterAssistant/digest.js`)

- Once a week, from 9:00 Monday in the owner's time zone, when the week has 3+ corrections or 9+
  answers: one model call names what the owner did 3+ times, each with a short standing order.
- Each pattern (at most three) reaches the owner in the Wenze bot as a proposal through the closed list
  (`proposals.js`): added to the rules only after his ✅, never by itself.

## Cost per day

- Safety relay: a question's ask about $0.003, the pre-send check on every relay about $0.0035; at
  about 10 relays a day, about $0.05.
- `reply_type`: a few output tokens per chat decision, about $0.02 a day. The digest: about $0.05 a
  week. Trust, corrections and learning at once use no model.

## A paid replay of past decisions (migration 0128, `recruiter-assistant/live_replay.py`)

- A super admin queues it on the settings API: `POST /api/settings/recruiter-assistant/replay` with
  `{capUsd (at most 3), cases: [...]}`; `GET .../replay/:id` reads the table. Never from a chat.
- A case is a past conversation decision by the bot's id of its notice (`notice`), its id
  (`eventId`), or when its notice reached the owner and the chat's title (`at`, `chat`: the ids the
  owner sees in his own Telegram are not the bot's), every conversation reply of a certainty band between two days (`band: {from, to,
  min, max}`), or a Safety answer in HIRING (`hiringMessageId`); `expect` lists checks (action,
  words it must or must not say, held or not, a HIRING post, a phone to a card, the reply type...).
- The worker picks it up within a minute and decides each case again with today's code: the chat up
  to the decided message (with HIRING and the owner's answers as they are now, never his later answers
  in that chat), pictures pulled into memory and dropped. Nothing is recorded as a decision, no HIRING
  post is proposed, nothing is sent: only reading calls on Telegram. It stops while $0.15 is still
  left under the cap, and the day's limit stops it too.
- The table: per case pass / fail / report / skipped / error, the action, the reply type, the new and
  old certainty, the held reasons (a pre-send flag by its kind only), and whether it would go by itself
  now (`wouldAuto`, the hub's own bar). The drafted words reach the hub only for that and are not kept.
  Scan picks and the owner's commands are listed as not replayed.

## Tests

`recruiter-assistant/test_safety_relay.py`, `recruiter-assistant/test_relay_source.py`,
`recruiter-assistant/test_chat_finish.py`, `recruiter-assistant/test_learning_now.py`,
`recruiter-assistant/test_live_replay.py`, `tests/recruiterAssistantTrust.test.js`,
`tests/recruiterAssistantTrustPg.test.js`, `tests/recruiterAssistantReplay.test.js`,
`tests/recruiterAssistantReplayPg.test.js`.
