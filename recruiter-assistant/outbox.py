"""Stage 3: send what the owner approved, after one last look at the chat.

No Telethon here (sender.py does the writing), so the tests drive it with
fakes. For each approved draft the hub hands over (claimed once, within the
owner's hourly cap):

- A reply in a chat is sent only if the chat is where the decision left it:
  its newest message is still the recruiter's message the draft answers.
  If the owner answered meanwhile, or the recruiter wrote again, it is
  reported `stale` and nothing is sent: the next message gets a fresh draft.
- An opening message to a post's author (from a group scan) is sent as
  approved: the first message, the forwarded post, the rest. Unless the owner's
  chat with that author already has the same post from the owner in the last
  day (8 December 2026: one post in two groups, both drafts approved, the same
  opening sent twice): then it is reported failed, with why, and nothing is sent.
- The owner's own command to write to a recruiter (tasks.py, 9 December 2026)
  is sent as approved, with no look at whose turn it is (the owner asked for
  it), but only to a chat the owner allowed.
- Stage C: then the draft's other actions, in order (send to another chat,
  forward messages), each recipient resolved and checked against the chats the
  owner allowed (`allowed_ids`) right before it is used.
- Whatever happens is reported to the hub, which tells the owner. A failure
  is never retried by itself: the owner decides again.
- The report lists every message it put in Telegram, even when a later step
  failed, so learning (learner.py) never takes them for the owner's own words.
- The owner's word to edit or delete a message the app sent (owner_acts.py, 11
  December 2026), after ✅ on its preview: only in a chat the owner allowed;
  sender.py reads the message again first.
- The owner's HIRING command (tasks.py, hiring.py): the album (by reference),
  then the owner's tag as a reply under it. When Telegram gives no answer, the
  HIRING chat is read again before anything is said: a post that is there
  counts as posted and is never sent twice; nothing is retried by itself.
  Then the recruiter is told "checking with safety" (safety_note.py).
"""
import re
from datetime import datetime, timedelta, timezone

import safety_note
import scanning
from sender import SendError

SPACES = re.compile(r"\s+")
OPENED_WITHIN = timedelta(hours=24)
OPENED_HISTORY = 40


def _same(a, b):
    return SPACES.sub(" ", str(a or "")).strip() == SPACES.sub(" ", str(b or "")).strip()


class NotAllowed(Exception):
    pass


class Outbox:
    def __init__(self, reader, sender, hub, log=print, allowed_ids=lambda: set(), on_opened=None,
                 clock=lambda: datetime.now(timezone.utc), notes=None, watched_ids=lambda: set(),
                 may_forward=lambda source, to, chat_id: False):
        self.reader = reader
        self.clock = clock
        self.sender = sender
        self.hub = hub
        self.log = log
        self.allowed_ids = allowed_ids
        self.may_forward = may_forward  # pipeline.may_forward: the same rule once more, right before sending
        # Migration 0124: a chat it just opened is read from now on (pipeline.note_opened).
        self.on_opened = on_opened
        # `notes` is the pipeline's own set: what the note wrote answers nothing (safety_note.py).
        self.note = safety_note.SafetyNote(reader, ids=notes, watched_ids=watched_ids, clock=clock)

    async def run_once(self):
        items = await self.hub.approved()
        for item in items:
            sent = []
            outcome, error = await self._send(item, sent)
            try:
                await self.hub.result(item["id"], outcome, error, sent)
            except Exception as err:  # noqa: BLE001 - the hub gives an unreported claim back as failed
                self.log(f"[RA] could not report draft {item.get('id')}: {type(err).__name__}")
        return len(items)

    @staticmethod
    def _note(sent, chat_id, ids):
        sent.extend({"chatId": str(chat_id), "messageId": str(i)} for i in ids or [] if i)

    async def _send(self, item, sent):
        draft = item.get("draft") or {}
        if draft.get("hiring"):
            outcome, error = await self._send_hiring(draft["hiring"], sent)
            if outcome == "sent":
                error = await self._tell_recruiter(draft["hiring"], sent)
            return outcome, error
        if item.get("action") in ("edit_sent", "delete_sent"):
            return await self._fix_sent(item, draft, sent)
        messages = [m for m in draft.get("messages") or [] if str(m).strip()]
        actions = draft.get("actions") or []
        if item.get("action", "reply") != "reply":
            messages = []
        if not messages and not actions:
            return "failed", "the draft has nothing to send"
        step = "the reply"
        try:
            if draft.get("message_id"):
                already = await self._already_opened(int(item["chatId"]), int(draft["message_id"]), draft.get("author_id"))
                if already:
                    return "failed", already
                ids = await self.sender.opener(int(item["chatId"]), int(draft["message_id"]), messages)
                if draft.get("author_id"):
                    self._note(sent, draft["author_id"], ids)
                    if self.on_opened:
                        try:
                            await self.on_opened(int(draft["author_id"]), max((i for i in ids if i), default=0))
                        except Exception as err:  # noqa: BLE001 - it went out; the hub keeps the chat anyway
                            self.log(f"[RA] could not start reading the opened chat: {type(err).__name__}")
                return "sent", None
            chat_id = int(item["chatId"])
            if item.get("source") == "command" and messages and not actions:
                if chat_id not in self.allowed_ids():
                    return "failed", "that chat is not one you allowed"
                self._note(sent, chat_id, await self.sender.reply(chat_id, messages))
                return "sent", None
            # "messages" are words INTO this chat only for a reply; a HIRING post's caption
            # travels as an action to the hiring chat, never to the recruiter.
            if messages and item.get("action", "reply") == "reply" and draft.get("relay"):
                # Safety's answer (safety_relay.py) answers no message of the chat: stale only when the
                # owner wrote there since, and it replies to the recruiter's message about the driver.
                if not await self._no_owner_since(chat_id, item.get("messageIds") or []):
                    return "stale", None
                self._note(sent, chat_id, await self.sender.reply(chat_id, messages, reply_to=draft.get("reply_to")))
            elif messages and item.get("action", "reply") == "reply":
                if not await self._still_current(chat_id, item.get("messageIds") or []):
                    return "stale", None
                self._note(sent, chat_id, await self.sender.reply(chat_id, messages))
            for number, action in enumerate(actions, 1):
                step = f"action {number}"
                to = await self._recipient(action["to"], chat_id)
                if action["type"] == "send":
                    self._note(sent, to, await self.sender.reply(to, action["messages"]))
                elif action["type"] == "add_docs":
                    # Documents for a driver already in HIRING, under his post (11 December 2026); only from this chat.
                    if str(action.get("from_chat")) != str(chat_id):
                        raise NotAllowed("documents may only come from this chat")
                    self._note(sent, to, await self.sender.album(to, chat_id, action["message_ids"], None,
                                                                 reply_to=action["card_id"]))
                elif action["type"] == "add_phone":
                    # The driver's phone into his HIRING card (phones.py): checked again right before editing.
                    await self.sender.add_phone(to, action["card_id"], action["phone"])
                else:
                    source = int(action["from_chat"])
                    if not self.may_forward(source, to, chat_id):
                        raise NotAllowed("messages may be forwarded only to your contacts, from this chat or HIRING")
                    self._note(sent, to, await self.sender.forward(to, source, action["message_ids"]))
            return "sent", None
        except NotAllowed as err:
            return "failed", f"{step}: {err}"
        except Exception as err:  # noqa: BLE001 - reported to the owner in words, never retried
            self.log(f"[RA] sending draft {item.get('id')} failed at {step}: {type(err).__name__}")
            return "failed", f"{step}: Telegram refused it ({type(err).__name__})"

    async def _fix_sent(self, item, draft, sent):
        """Edit or delete a message the app sent (the hub checked that it did), as the preview showed."""
        chat_id = int(item["chatId"])
        if chat_id not in self.allowed_ids():
            return "failed", "that chat is not one you allowed"
        ids = [int(i) for i in draft.get("sent_ids") or []]
        try:
            if item["action"] == "edit_sent":
                new = (draft.get("messages") or [""])[0]
                if len(ids) != 1 or not str(new).strip():
                    return "failed", "nothing to edit"
                self._note(sent, chat_id, await self.sender.edit_sent(chat_id, ids[0], new, (draft.get("old") or [""])[0]))
            else:
                await self.sender.delete_sent(chat_id, ids)
            return "sent", None
        except SendError as err:
            return "failed", str(err)
        except Exception as err:  # noqa: BLE001 - e.g. Telegram's 48 hours to edit are over
            self.log(f"[RA] fixing message(s) in {chat_id} failed: {type(err).__name__}")
            return "failed", f"Telegram refused it ({type(err).__name__})"

    async def _send_hiring(self, post, sent):
        to, source = int(post["to"]), int(post["from_chat"])
        if to not in self.allowed_ids():
            return "failed", "that HIRING chat is not the one on the settings page any more"
        if post.get("upload"):
            return await self._send_upload(post, to, sent)
        first = None
        for number, group in enumerate(post["groups"]):
            caption = post["caption"] if number == 0 else None
            try:
                ids = await self.sender.album(to, source, group, caption)
            except SendError as err:
                return "failed", f"post {number + 1}: {err}"
            except Exception as err:  # noqa: BLE001 - Telegram may have posted it before the answer was lost
                found = await self._find(to, post["captionText"]) if number == 0 else None
                if not found:
                    self.log(f"[RA] HIRING post {number + 1} failed: {type(err).__name__}")
                    return "failed", (f"post {number + 1}: Telegram did not confirm ({type(err).__name__}); "
                                      "look in HIRING before asking again")
                ids = [found]
            self._note(sent, to, ids)
            first = first or (ids[0] if ids else None)
        return await self._tag(post, to, first, sent)

    async def _tag(self, post, to, first, sent):
        if post.get("tag") and first:
            try:
                self._note(sent, to, await self.sender.reply(to, [post["tag"]], reply_to=first))
            except Exception as err:  # noqa: BLE001 - the post is there; the owner adds the tag
                if not await self._find(to, post["tag"]):
                    return "failed", f"the post is in HIRING, but the tag was not added ({type(err).__name__}): add it yourself"
        return "sent", None

    async def _tell_recruiter(self, post, sent):
        """The driver is in HIRING: "checking with safety" to his recruiter (safety_note.py).
        @returns None, or what the owner should know (the post itself is there whatever happens here)."""
        chat_id = int(post["from_chat"])
        try:
            if not await self.note.due(post):
                return None
            self.note.writing.add(chat_id)
            try:
                ids = await self.sender.reply(chat_id, [safety_note.TEXT],
                                              reply_to=next(iter(safety_note.documents(post)), None))
                self.note.ids.update((chat_id, i) for i in ids)
            finally:
                self.note.writing.discard(chat_id)
            self._note(sent, chat_id, ids)
            return None
        except Exception as err:  # noqa: BLE001 - said to the owner, never retried
            self.log(f"[RA] the recruiter in {chat_id} was not told: {type(err).__name__}")
            return f'The recruiter was not told "{safety_note.TEXT}" ({type(err).__name__}): tell them yourself.'

    async def _send_upload(self, post, to, sent):
        """Photos the owner gave it himself (photo_post.py): read from the hub's memory, posted as one album."""
        upload = post["upload"]
        files = []
        for n in upload.get("order") or []:
            f = await self.hub.upload_file(upload["id"], n)
            if not f:
                return "failed", "the photos are gone (the server restarted, or it took too long): send them again"
            files.append((f["data"], f["mime"]))
        try:
            ids = await self.sender.album_files(to, files, post["caption"])
        except Exception as err:  # noqa: BLE001 - Telegram may have posted it before the answer was lost
            found = await self._find(to, post["captionText"])
            if not found:
                self.log(f"[RA] the photo post failed: {type(err).__name__}")
                return "failed", f"Telegram did not confirm ({type(err).__name__}); look in HIRING before asking again"
            ids = [found]
        self._note(sent, to, ids)
        return await self._tag(post, to, ids[0] if ids else None, sent)

    async def _already_opened(self, group_id, post_id, author_id):
        """Why this opening would repeat one already in the author's chat, or None.

        The post's words (scanning.post_key) are looked for among the owner's messages in that chat
        from the last day: a second ✅, an older draft, or the owner by hand. Not being able to read
        is not a reason to stop: the hub already refuses a second draft for the same post or driver.
        """
        if not author_id or self.reader is None:
            return None
        try:
            found = await self.reader.by_ids(group_id, [post_id])
            key = scanning.post_key(found[0].text) if found and found[0] is not None else None
            if not key:
                return None
            history = await self.reader.history(int(author_id), OPENED_HISTORY)
        except Exception as err:  # noqa: BLE001 - see above
            self.log(f"[RA] could not check the chat with {author_id} before opening: {type(err).__name__}")
            return None
        since = self.clock() - OPENED_WITHIN
        for m in reversed(history):
            if m.from_owner and m.date and m.date >= since and scanning.post_key(m.text) == key:
                stamp = m.date.strftime("%H:%M UTC")
                return f"not sent twice: this post is already in your chat with the recruiter (#{m.id}, {stamp})"
        return None

    async def _find(self, chat_id, text):
        """The id of the owner's message with this text among the chat's newest ones, or None."""
        try:
            for m in reversed(await self.reader.history(chat_id, 20)):
                if m.from_owner and _same(m.text, text):
                    return m.id
        except Exception as err:  # noqa: BLE001 - not knowing is reported as not posted
            self.log(f"[RA] could not look in chat {chat_id}: {type(err).__name__}")
        return None

    async def _recipient(self, target, chat_id):
        """Resolve "@username" or an id, and refuse a chat the owner did not allow."""
        try:
            resolved = await self.reader.resolve(target)
        except Exception as err:  # noqa: BLE001 - an unknown name is a refusal, not a guess
            raise NotAllowed(f"{target} could not be found") from err
        if resolved != chat_id and resolved not in self.allowed_ids():
            raise NotAllowed(f"{target} is not a chat you allowed")
        return resolved

    async def _history(self, chat_id):
        """The chat's newest messages, without the "checking with safety" it wrote itself."""
        return [m for m in await self.reader.history(chat_id, 5) if (chat_id, m.id) not in self.note.ids]

    async def _no_owner_since(self, chat_id, message_ids):
        seen = max((int(i) for i in message_ids), default=0)
        return not any(m.from_owner and m.id > seen for m in await self._history(chat_id))

    async def _still_current(self, chat_id, message_ids):
        answered = max((int(i) for i in message_ids), default=0)
        history = await self._history(chat_id)
        if not history:
            return False
        newest = history[-1]
        return newest.id == answered and not newest.from_owner
