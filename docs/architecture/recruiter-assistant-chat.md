# Recruiter Assistant: what a conversation's decision goes through (11 December 2026)

Part of [the Recruiter Assistant](recruiter-assistant.md). The owner approved this batch on 11
December 2026 after three days of recruiter-watch's mistake list; each rule names the case behind it.

## Which messages of a partner's group are handled (`prefilter.for_owner`)

- A private chat is handled whole. In a group of the watch folder a new message counts when it names the
  owner, replies to the owner, **offers a driver** (a photo or file, or a post naming years of experience),
  or comes from someone who offered one there within a day ("he wants 90", "can we do it?").
- Other talk, a request for a driver and anything a bot posts (the website's applications) are passed over
  without the model.
- Until 28 December 2026 only the first two counted, so most drivers offered in partner groups were skipped
  without a word (in two weeks 42 of 144 bursts were handled; the new rule takes 117).
- The recruiter is the one who offered the driver, even when somebody else wrote last: the HIRING post's
  referral and the recruiter's own cards in HIRING, now read for groups too, go by that person.

## The model sees the recruiter's pictures (`chat_vision.py`, `prompts.CHAT_JOB`)

- The recruiter's new photos, image files and link previews (at most 4, 8 MB) go to the model with
  the conversation as image blocks, each after its "#id", read into memory only. When there is room, the
  pictures the same person sent before the new messages, within a day, go too, marked "sent earlier"
  (28 December 2026: a "?" or "CHECK HIM" after the photos left the model without them, 10 times in two weeks).
- From a CDL it reads the name, age, class, original issue date and restrictions; from a medical card
  its expiry; it checks them against the rules (age limit, CDL-A, minimum years; an automatic-only
  restriction is fine). A screenshot saying the driver is unavailable closes the lead. (Before: it could
  not see a CDL, a medical card or a "he can't drive" screenshot; eight drivers were posted by hand.)
- **Never kept** ([hiring-cdl-reading.md](hiring-cdl-reading.md)): the model is told never to write the
  date of birth, licence number or address; `privacy.py` takes dates, licence numbers, long ids and
  street addresses out of the reason again before it is recorded; guards hold messages with such
  numbers. The birth year the model reads only checks the age limit in code and is never recorded.

## A HIRING post from the conversation (`hiring_post.py`, `chat_finish.py`)

- When the documents are in and the driver fits, the model fills `hiring_post` (photo #ids in the
  order CDL front, CDL back, medical card; name, birth year, years, pay). The program builds the post
  by the owner's template (`hiring.py`, the same as the owner's command) and records it as a preview:
  **always the owner's ✅, never by itself** (hub `sendPlan`), once per driver, never for a driver
  already in HIRING, and never retired by a newer decision about the chat.
- Documents that arrive later for a driver already posted (`hiring_docs`) become an `add_docs` action:
  the pictures posted as a reply under his HIRING card, only from the chat they came in, always held
  for ✅. A refusal (no HIRING chat, a missing line, a rule) is said in the decision's reason; a silent
  decision with one becomes "Needs you", since a silent one is never told (28 December 2026).
- **The only way to HIRING.** The model's older action `post_hiring` (forward the documents, send the
  caption) was always blocked as "no message to send", so a driver's papers brought a "Needs you" instead of
  a preview. The model no longer has it (28 December 2026); the hub keeps the name for the preview's record.

## The recruiter is told "checking with safety" (`safety_note.py`)

- The owner, 25 December 2026: after a post to HIRING the recruiter heard nothing until Safety
  answered, unless the owner wrote it himself.
- When a HIRING post goes out on the owner's ✅ (its preview says this too) and the tag for Safety is
  under it, the outbox writes the fixed words "checking with safety" in the chat the documents came
  from, as a reply to them. Once per post, no model, never on a timer (that was tried and removed on 9
  December, [drafts](recruiter-assistant-drafts.md)).
- Only in the recruiter's own private chat, or a group the assistant talks in where the recruiter posted
  the documents; never in a group it only scans. Not when the owner's side said "checking", "will check"
  or "to / with safety" there after the documents, within the last hour.
- **It answers nothing the recruiter asked, so it never counts as the owner's answer.** What it wrote is
  kept in memory (`Pipeline.notes`): the waiting drafts of that chat stay, a question asked a second
  earlier is still answered, and Safety's answer about another driver is still relayed. After a restart
  the note is an ordinary message of the owner's.
- The post stands whatever happens here: when the recruiter could not be told, the owner's notice says so.

## HIRING and Safety in the chat (`hiring_context.py`)

- The recruiter's cards in HIRING come with Safety's answer under each (#Approved, #NotApproved, a
  question, or none yet), read from HIRING's last 200 messages. The model may never say Safety is still
  checking after a decision (11 December 2026: "safety still checking him" a minute after #NotApproved).
- One read serves every chat for up to five minutes, and any new message in HIRING (Safety's answer,
  the owner's new card) drops it at once (`Pipeline.note_hiring`), so an answer a minute old is in
  the prompt. A card is matched to the chat by its referral link (the recruiter's @username or id):
  a card whose link names an old or wrong username matches no chat.

## A lease driver waits for the owner (`chat_finish.py`)

- The owner, 11 December 2026: lease only for team drivers, never lease-to-own. When the recruiter's
  words in the chat (their messages and every forward, over the history the model read) say lease
  with no team driver, or say solo, or say lease-to-own, anything that would go out waits for ✅
  ("lease is for team drivers only: your call"). It reads the chat, never the rules text (10 December
  2026: "$700 works bro, if qualified" for a lease-to-rent solo driver was 88% sure and would have
  gone by itself; the lease was only in the recruiter's post the owner forwarded). "Morning team" is a
  greeting, not a team.
- A phone with no driver name goes to the recruiter's one card from the last three days without a phone
  and not declined; two such cards, or none, ask the owner ("<phone> From Leo").

## Religion, national origin and race never count (`protected.py`)

- A scan pick's red flags and "not in your rules" items that name religion, national origin, race or
  skin colour are dropped, so they neither stop nor hold a pick ("Muslim", "NATIVE"). A legal question
  about the licence or the right to work (for example "Non-Domiciled") still goes to the owner.
- A message that mentions religion, national origin or race is held by the guards.

## Uzbek and a bare yes or no (`ambiguity.py`)

- The model is told "to'g'ri kelmadi" / "tori kemidi" = it does not suit; "kere" / "kerak" = needed.
- A bare yes or no answering the owner's question asked in the negative ("85ga yo deyaptimi?" → "Не")
  is never acted on: only one short clarifying question may stand, anything else goes to the owner.

## The pre-send check (`presend.py`)

- A second model call (Sonnet, effort low) reads every outgoing message, a reply, an opening to a post's
  author or a message to another chat, with the chat's last 15 messages, the owner's rules and the
  HIRING block. It flags: a wrong fact, the wrong person, "bro" to a woman, changed terms or price,
  MVR / PSP / Clearinghouse results, religion or origin, negotiating after a decline. A flag holds the
  draft for the owner's ✅ with the reason ("pre-send check: …"); a check that cannot run holds it too.
- Cost: about $0.0035 a message with the cache warm, about $0.012 for the first in five minutes.

## Tests

`recruiter-assistant/test_batch_1211.py`, `recruiter-assistant/test_chat_finish.py`,
`recruiter-assistant/test_safety_note.py`, `recruiter-assistant/test_nothing_lost.py`,
`tests/recruiterAssistantBatch1211.test.js`, `tests/recruiterAssistantWaitingPg.test.js`.
