# Recruiter Assistant: judging a group's posts, and saying a thing once

Part of [the Recruiter Assistant](recruiter-assistant.md). Written after the
owner's review of the scan picks of 8 December 2026.

## What went wrong that day

- A post that replied to the same recruiter's earlier message about the driver
  (where the recruiter admitted a bad record) was offered at 30%: only the
  reply was read.
- Good posts that only left out a detail the owner asks about later (the
  driver's age) were scored too low to send by themselves.
- One driver posted in two groups got two openings.
- A condition the owner's rules never mention was scored as fine.
- One chat brought the owner eight near-identical "Needs you" notices in seven
  minutes.

The owner's hiring rules themselves (pay, what counts as a red flag)
stay in the rules text on the settings page: this repository is public.

## Every post is read once (`recruiter-assistant/group_scan.py`)

28 December 2026: a pass read the newest 200 messages only, and up to 442 came between two passes four hours
apart; about 24% of two groups' messages on 22-23 December were stepped over, and nothing said so. The tests
missed it because their fake Telegram gave the oldest messages first; the real one gives the newest.

- A pass reads everything since the group's cursor, up to a day back (an older offer is gone).
- The cursor moves only when the posts were judged. A pass that failed, that could not reach the model, or
  whose answer could not be read is made again in ten minutes, not at the next interval. After three
  unreadable answers in a row the posts are given up and the owner is told the group and how many.
- A decision's record names at most 300 message ids (the hub refuses more).

## Judging a post (`recruiter-assistant/decisions.py`, `scanning.py`, `prompts.py`)

- **A post's author's own earlier message is read with it.** The worker fetches
  the replied messages that are not in the batch (`scanning.replied_ids`, at
  most 20, by id) and puts each inside its post as `<replied_to>`, **only when
  the same person wrote both**. If they cannot be read, the posts are still
  judged, without them.
- **A comment is never an offer** (8 December 2026: a "dm" under another
  recruiter's driver post was read together with that post, picked, and its
  commenter was written to). A post of fewer than five words
  (`prefilter.is_comment`: "dm", "+", "pm me") never reaches the model; the
  scan's summary counts it as "a comment, not a driver post". Another person's
  message is never put inside a post, and the model is told that the opening
  goes to the post's author, so a post that only answers another message is no
  pick.
- **A request for a driver is no offer** (9 December 2026: "Sap completed clean
  driver kere 2year exp", where "kere" means "needed", was answered as an offer).
  `prefilter.DEMAND` drops "driver kerak / kere", "kimda bor", "need a driver",
  "looking for drivers", "hiring" before the model ("asks for a driver (not an
  offer)"); "ish kerak" (a driver who needs a job) is an offer and kept. The
  scan job says the same.
- **Company drivers and owner-operators are hired; lease only for team
  drivers** (the owner, 9 and 11 December 2026): lease-to-own, and a lease post
  for a solo driver, are dropped before the model. The percentage limit is a company
  driver's: an O/O or lease post's percentage is its share of gross ("88%
  gross") and is left to the model and the owner's rules.
- **A passenger is a no, except the driver's wife or husband** (the owner, 9
  December 2026, after Safety): the prefilter keeps a post whose passenger is
  a spouse ("wife", "husband", "spouse", "xotini").
- **A Clearinghouse "prohibited" status is an open SAP** (9 December 2026: it
  was asked about as "not in your rules"): "PROHIBITED STATUS", "Clearinghouse
  … prohibited" drop the post before the model as "SAP not completed".
- **CDL held less than the minimum** (8 December 2026: "3 years exp actual /
  with CDL 5 months" was opened): "CDL 5 months", "CDL-A: 1 year", "18 months
  with CDL" below the minimum experience drop the post before the model,
  "CDL held less than 2 years". Experience without the CDL does not count.
- **Experience that makes the driver older than the limit** (8 December 2026:
  "43 years" of experience under an age limit of 60): with no age stated,
  experience plus 18 (the youngest age that holds a CDL) above the limit drops
  the post before the model, "older than 60 (43 years of experience)".
- **`red_flags`:** for every pick the model lists each stop or red flag the
  owner's rules name that it sees in the post or the message it replies to;
  a wish the rules leave to a talk is not one (the owner, 8 December 2026: a
  driver who asks for a certain truck is talked to, not skipped). A
  pick with any is never offered, whatever its confidence; the scan's summary
  says "N stopped by a red flag (#id: flag)".
- **A missing detail is not a doubt.** The model is told that a detail the post
  leaves out is no reason to skip it or to lower its confidence: it picks the
  post, and the detail is checked later, the way the owner's rules say.
- **`outside_rules`:** what the post says that the owner's rules do not cover at
  all. Such a pick is offered **held** (`held_by: "not in your rules: …"`), so
  it waits for the owner's ✅ in every mode, even under the 70% bar and even
  when sure. The notice says "Your call first: …".
- Under 70% with neither: counted, not offered (as before).

## One driver, one opening (`lib/recruiterAssistant/repeats.js`, `services/recruiterAssistant/repeats.js`)

- The worker sends with each pick the driver's name as the post writes it and
  `post_key`: a hash of the post's words (case, spacing and emoji ignored).
- The hub keeps `driver_key`: the name's letters, accents dropped, words of two
  letters or more, in any order; a single word is no key.
- Before a pick is recorded, the hub looks for an opening offered in the last
  24 hours for the same author and `post_key`, or the same `driver_key`. If
  there is one, the pick is recorded as `silent` with `repeat_of` and the reason
  "Already offered: the same driver as post #… in …": nothing is sent and the
  owner is not told. A pick folded that way never counts as the first, nor
  does one that expired, failed or went stale, or one the owner was never told
  about (9 December 2026: a driver whose first draft had expired unanswered
  was folded when posted again, and lost twice). What counts: sent, waiting,
  on its way, turned down by the owner, or told to the owner as a question.
- **A recruiter written to in the last 7 days** (8 December 2026: a driver
  turned down for too little CDL time was reposted ten minutes later with
  other words and no name, and opened again): the hub reads the openings to
  that author from the week that were actually **sent** (`recentOpenersTo`):
  "already written to" means a message went out. The same driver by name is
  folded as above. When the drivers cannot be told apart by name (either post
  names nobody), the opening is offered **held**: "already written to on …
  about post #…: same driver?", so it waits for the owner's ✅ in every mode.
  Openings that all name other drivers go as usual.
- **Right before an opening goes out** (`outbox.py`, 8 December 2026: two
  drafts for one post, recorded before the check above existed, were both
  approved and both sent), the worker reads the group post and the owner's
  chat with its author. If the owner sent the same post's words there in the
  last 24 hours (a second ✅, an older draft, or the owner by hand), nothing is
  sent and the draft is reported failed: "not sent twice: this post is already
  in your chat with the recruiter (#id, time)". If either cannot be read, the
  opening goes as approved (the hub's check above still stands).

## At most 12 openings a day (`OPENERS_PER_DAY`)

- Telegram limits an account that sends many cold messages. In December 2026 the
  owner set at most 3 openings per scan and 12 a day. Both were only in the rules
  text, and the model sees one group at a time, so it cannot count a day.
- The hub counts the day (the owner's time zone): openings sent, approved or on
  their way. After the 12th, a pick is recorded as `silent` ("Not offered: 12
  openings already went out today, your limit") and the owner is not asked. It
  does not count as offered: the same driver posted again tomorrow can be. An
  opening already waiting for ✅ still goes out when the owner presses it.

## A recruiter the owner already talks to, and "bro" (`recruiter-assistant/courtesy.py`)

- A recruiter who already has a private chat with the owner gets an opening
  like anyone else. From 9 to 25 December 2026 each one waited for ✅, although
  the owner had said on 16 December "that is not a reason to ask me", and many
  expired unanswered.
- Such an opening is still offered **held** in two cases, read from that chat:
  their last message is less than a day old and has no answer yet (the opening
  would push it out of sight), or nearly the same post is in the chat from the
  last 7 days (60% of the words in common: "same driver?"). The week's memory
  above ("already written to on …") stands too.
- "bro" (9 December 2026: a draft to a woman said "85 berse bomadimi bro?"): a
  draft may say it only in a chat where the owner himself has written it
  (Telegram search of the chat, the owner's messages only). Anywhere else the
  word is taken out before the draft is recorded. If the chat cannot be read,
  the word is taken out.

## Regression cases (`recruiter-assistant/replay.py`)

- Every mistake the owner or the watchers find becomes a case: what came in
  (posts or a chat), what the model answered that day, and what must happen.
- The cases come from real chats, so they are kept in a private file outside
  this repository. The public tests use made-up ones.
- `python recruiter-assistant/replay.py CASES.json` replays every case through
  the real code (prefilter, scan, chat, outbox) with the recorded model answer,
  and prints pass / fail / model only. Kinds: prefilter, scan, chat, opener,
  and reply (an approved reply against the chat as it
  is when the worker sends it).
- **No merge while any case fails.** Cases marked `model_only` check the
  model itself; they wait for a runner where the model key is (the server).

## One "Needs you" per chat in 15 minutes

- A "Needs you" (`ask_owner`) about a conversation is not told again when the
  owner was told one about the same chat in the last 15 minutes. It is still
  recorded and shown on the page.
- Never folded: a held scan pick (it is about a post, not the chat), a question
  that carries actions, and a phone that could not be added to its HIRING card
  (`always_tell`, `phones.ask`).

## Tests

`recruiter-assistant/test_scan_rules.py`, `recruiter-assistant/test_scan_comments.py`, `recruiter-assistant/test_batch_1209.py`, `recruiter-assistant/test_opener_once.py`, `tests/recruiterAssistantRepeats.test.js`,
`tests/recruiterAssistantRepeatsPg.test.js`.
