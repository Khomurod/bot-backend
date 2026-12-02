# The leads bot in a recruiter's private chat

**Owner, 2 December 2026:** the leads group keeps getting everything, exactly
as before. A recruiter whose Telegram is linked ALSO gets, in a private chat
with the same leads bot, everything about the conversations on THEIR number,
and can answer there: the answer goes out by SMS from their number, just like
an answer in the group.

## Linking

1. The recruiter opens the leads bot in Telegram and presses **Start**.
   `leads-bot/webhook/private_chat.py` passes it to
   `POST /api/internal/leads-bot/start` (shared secret), which records the
   person in `leads_bot_starts` (Telegram id, first and last name, username;
   nothing else) and answers with what the bot says: linked to whom, or how to
   get linked, with their Telegram id.
2. An administrator opens **Settings → Recruiters & Numbers → the recruiter →
   Edit → Telegram**, picks the person, and presses **Save Telegram**
   (`PUT /api/recruiters/:id/telegram`, admin-guarded).
   `recruiters.telegram_user_id` is set, and the bot writes "You are linked to …"
   to them. The page says whether that message got through.

The rules (`services/facebookLeads/recruiterTelegramLink.js`):

- **Only someone who pressed Start can be linked.** A bot cannot open a private
  chat by itself, so a typed id would look linked and receive nothing. The
  picker offers only `leads_bot_starts`.
- **One Telegram account is one recruiter**, and one recruiter has one account
  (`uniq_recruiters_telegram_user`, a partial unique index). Someone already
  linked elsewhere is shown in the picker but cannot be chosen; the server
  answers 409 naming the other recruiter.
- **Unlinking** (Not linked → Save) stops the private copies, and a reply from
  that chat is refused from then on (below).

## What arrives privately

The rule is **whose number**: the mirror row's `recruiter_id`, nothing else
(`services/facebookLeads/recruiterDm.js`).

| In the group | Privately, to the number's recruiter |
|---|---|
| A new lead texted from their number, and the "AutoMessage sent" notice | The lead card and a copy of the notice (`facebookLeadEventProcessor` → `sendLeadToRecruiter`) |
| A candidate's text to their number (photos too) | A copy of the group message, before any after-hours answer (`registerSmsMirror`) |
| Wenze's after-hours answer from their number | A copy (`afterHoursThread.postAiReplyToThread`) |
| Someone's answer typed in the group | "💬 *name* answered in the group, SMS to …" (`smsReplyRelay`) |

A lead that **fell back to the shared company number** is on nobody's number
and stays in the group only. An inactive recruiter, or one with no Telegram,
gets nothing privately.

**A copy is a link, not a second mirror row.** `recruiter_dm_messages` maps
(private chat, message) to the GROUP message's `facebook_lead_sms_mirrors` row.
Every mirror row stays a group message, so the conversation's record, and the
transcript the after-hours reply reads, is still one row per SMS.

**Best-effort, always.** A recruiter who blocked the bot, or a Telegram error,
costs nothing: the group already has the message, and nothing in
`recruiterDm.js` throws to its caller. Logs carry the recruiter's id only,
never a number, a candidate or a text.

## Answering privately

A reply in the private chat goes the same way as a reply in the group
(`leads-bot/webhook/connect_command.py` `_handle_leads_hub_reply` now accepts
private chats; `services/facebookLeads/smsReplyRelay.js`):

1. The group lookup finds nothing, so `findPrivateReply` follows the link. It
   answers only while the chat is **still linked, to the same recruiter the copy
   was sent to**; otherwise 403 with words for the person. An unlinked person
   keeps the old messages on their phone and must not text from a recruiter's
   number with them.
2. The SMS leaves from the conversation's number (`sendReplyFromMirror`, with
   its usual fallback to the shared number).
3. It is **shown in the group** as a reply to the conversation's message:
   "💬 *recruiter* answered privately, SMS to … from …".
4. It is recorded once as `outbound_recruiter`, keyed on **that group post** (or
   a negative id when the post failed, as Wenze's own answers are), and the
   recruiter's private message is linked to the conversation too.
5. Wenze stands down for the night, as for any human answer.
6. "✅ Sent via SMS …" is confirmed **in the private chat**.

A reply typed in the group is unchanged (keyed on the recruiter's own group
message, confirmed in the group) and is then copied to the owner's private
chat.

Anything else written privately gets one line on how to answer (reply to the
candidate's message); `/start` again says whether they are linked.

## Tests that guard this

| Area | Test |
|---|---|
| The private reply, the group echo, the key, the 403s, the inbound copy before after-hours | `tests/leadsBotPrivateReply.test.js` |
| The lead copy, blocked bot, `/start`, linking rules, the notes, the after-hours copy | `tests/leadsBotPrivateChat.test.js` |
| The lead event hands the notice to the private chat; a fallback lead does not | `tests/facebookLeadRecruiterFlow.test.js` |
| Migration 0114 on real PostgreSQL: starts, one account per recruiter, the link and its cascade | `tests/leadsBotPrivateChatPg.test.js` |
| The Telegram picker | `admin/src/pages/settings/ringcentral/RecruiterTelegram.test.jsx` |
| `/start`, the hint, a private reply relayed with who typed it (Python) | `leads-bot/test_private_chat.py` |
