# Recruiter Assistant: drafts that wait, and what the chat model is told about HIRING

Part of [the Recruiter Assistant](recruiter-assistant.md), Stage 3. Written on
9 December 2026, after drafts expired unanswered, a holding "checking" went to
the wrong recruiter, three drafts came for one burst of messages, and a "not
posted to HIRING" was wrong.

- **Reminded once, nothing sent by itself** (migration 0126, the owner 9
  December 2026; `lib/` and `services/recruiterAssistant/waiting.js`): after
  15 minutes without an answer the owner is reminded once, as a reply to the
  notice, saying how long it has waited (a draft over an hour old is not
  reminded, so a deploy does not remind every old draft at once). A holding
  "checking" sent by itself at 30 minutes was tried and removed the same day:
  it went to a recruiter who had just said "yes, available", where the next
  step was to ask for the CDL.
- **One live draft per conversation** (9 December 2026: one burst of four
  messages gave three near-identical drafts, and drafts were still reminded
  after the owner had answered): a newer decision about a chat retires its
  older drafts still waiting (`stale`, the notice says the chat moved on), and
  so does the owner's own message in the chat (the worker reports every message
  the account sends in a chat it reads, `ownerAnswered` on the cursor). An
  opening to a post's author and the owner's command are never retired so.
- **What HIRING already has** (`recruiter-assistant/hiring_context.py`): before
  a private chat is decided, the HIRING chat on the page is searched (once in
  five minutes, and again at once after any new HIRING message) for the owner's
  cards referring to this recruiter, and their
  names and dates go to the model, which may not say "not posted" without them.

## Tests

`tests/recruiterAssistantWaiting.test.js`, `tests/recruiterAssistantStale.test.js`,
`tests/recruiterAssistantWaitingPg.test.js`, `recruiter-assistant/test_stale_drafts.py`.
