# Recruiter Assistant: more in "Talk to the assistant" (11 December 2026)

**Read with [`recruiter-assistant.md`](recruiter-assistant.md) → Talking to the assistant.** The owner
writes in the "Talk to the assistant" box on the settings page or in plain words to the Wenze bot
(only from `owner_telegram_id`); the owner checks are those of that section, unchanged.

## Several changes in one message (`lib/recruiterAssistant/proposals.js`, `commands.py`)

- **Several changes in one message** (11 December 2026: seven rules took seven
  messages): "lease only for teams, small pets OK, 500 miles = no" is ONE
  proposal listing every setting, every new standing order and every exact
  rules edit, at most 12, applied by one ✅ in one settings write. Each item is
  checked on its own first; one bad item is named ("the setting
  dailyBudgetUsd: …", "the rules edit "…": that text is not in the rules any
  more") and nothing is proposed. The edits apply in order, and at ✅ the whole
  proposal is checked again: if one edit no longer finds its text, none of it is
  applied.

## Questions answered by reading

- **Questions answered by reading** (`recruiter-assistant/lookup.py`, 11
  December 2026): "what did Leo send today?", "who is waiting on Safety?",
  "today's report". The owner's chat hands such a question to Sonnet with
  read-only tools: the chats the app reads plus the HIRING chat (list, read,
  search), HIRING's cards of the last days with Safety's answer under each, and
  the day so far (hub `GET /report`: sent, waiting for ✅, "Needs you", HIRING
  posts, Safety's answers passed on; Safety's answers in HIRING today read by
  the worker). The answer passes `privacy.scrub`: never a CDL or licence number,
  a date of birth, an address or an SSN. Nothing is sent, changed or deleted;
  its cost counts toward the daily limit.

## Tests

`tests/recruiterAssistantTalk.test.js`, `tests/recruiterAssistantReportPg.test.js`,
`tests/recruiterAssistantConversation.test.js`, `recruiter-assistant/test_lookup.py`,
`admin/src/pages/settings/RecruiterAssistantTab.test.jsx` (the page lists every item of a proposal).
