# Recruiter Assistant: more in "Talk to the assistant" (11 December 2026)

Four abilities the owner asked for on 11 December 2026: several changes at once, drafts handled by
words, questions answered by reading, and fixing or deleting what the app sent.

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

## Drafts handled by words (`recruiter-assistant/owner_acts.py`, `services/recruiterAssistant/ownerActs.js`)

- "send the April draft", "skip all old drafts", "change it to: …, then send" act on drafts still
  waiting for ✅ only (the model sees them, with their ids, in STATE). The words must name exact
  drafts: when they fit several and the owner did not say "all", or fit none, the owner is asked
  which one, with buttons, and nothing moves.
- The owner's words count as the owner's ✅ only for the owner's message being answered right now:
  the hub (`POST /drafts`) checks that the message is the owner's, still being worked on, written
  in the Wenze bot (only `owner_telegram_id` reaches the assistant there) or in the box on the
  settings page (super admins only, as for ✅ on a proposal there). Each draft then moves through
  the same conditional UPDATE as a press on its button: one decided, sent or expired meanwhile is
  reported as such. Sending needs Ask me first or Auto, not paused; skipping works in any mode.
- A rewritten draft goes through the guards and the pre-send check again in the worker first; if
  either stops it, it keeps waiting and the owner is told why. Otherwise its words are replaced and
  it is approved, once (`edited_by_owner` on the draft), and its notice shows the new words.
- The answer says what happens: "Sending: Rec A (draft #9)", "Skipped: …", "Not waiting (sent)".
  Whether it went out is on the draft's own notice, as for a ✅ press (the chat may have moved on).

## Fixing or deleting what the app sent (`owner_acts.py`, `outbox.py`, `sender.py`)

- "edit the last message to Dayana to …", "delete what you sent to Kevin": only messages the app
  itself sent, from its own records (`sent_message_ids` on the event that sent them; the last two
  days are in STATE). Never a message the owner typed: the hub refuses to record an edit or a delete
  of any message its records do not show as sent by the app in that chat.
- The worker reads the message again (it must be there and be the account's own; an edit within
  Telegram's 48 hours), and an edit goes through the guards and the pre-send check. Then a preview
  waits for ✅ in the Wenze bot, in every mode: "#77 now: … / New: …" or "will be deleted for
  everyone". Nothing happens without that ✅.
- After ✅ the outbox does it, only in a chat the owner allowed: `sender.edit_sent` reads the message
  once more and edits it only if it still says what the preview showed; `sender.delete_sent`
  deletes for everyone (`revoke`), all the messages named or none. The notice then says "Edited" or
  "Deleted for everyone", or why not.
- This widens what `sender.py` may write: `test_read_only.py` now allows `delete_messages`, and
  allows `edit_message` and `delete_messages` only inside `add_phone`, `edit_sent` and `delete_sent`,
  with `edit_sent` and `delete_sent` called only from the outbox's `_fix_sent`.

## Tests

`tests/recruiterAssistantTalk.test.js`, `tests/recruiterAssistantReportPg.test.js`,
`tests/recruiterAssistantConversation.test.js`, `recruiter-assistant/test_lookup.py`,
`admin/src/pages/settings/RecruiterAssistantTab.test.jsx` (the page lists every item of a proposal),
`tests/recruiterAssistantOwnerActs.test.js`, `tests/recruiterAssistantOwnerActsPg.test.js`,
`recruiter-assistant/test_owner_acts.py`, `recruiter-assistant/test_read_only.py`.
