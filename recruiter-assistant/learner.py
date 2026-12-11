"""Learning from the owner's own past answers (migration 0120).

No Telethon here: the reader and the hub are handed in, so the tests drive it
with fakes. docs/architecture/recruiter-assistant.md → Learning.

- mine(): once at start and then once a day, read the owner's chats with
  recruiters (the "watch" chats) since the last pass (90 days the first time),
  find the pairs "they wrote → the owner answered" (examples.py) and hand them
  to the hub, which keeps each one once. Reading leaves the owner's unread
  counters as they were; nothing is written to Telegram.
- similar_text(): for a new message, how the owner answered the most similar
  ones before, and where he corrected the app's draft (migration 0127), ready
  for the model's prompt.
- mine_recent() (11 December 2026, "learn at once"): every few minutes, the
  chats where the owner wrote since the last pass are read again (two days),
  so an answer of his is learned minutes after it, not the next day. The same
  rules as the daily pass: never a message the assistant sent, never a
  forward, never an answer from the last 15 minutes (it is read next time).
"""
import asyncio
from datetime import datetime, timedelta

import examples
import prompts

FIRST_DAYS = 90
OVERLAP = timedelta(days=2)
MINE_LIMIT = 1500
BATCH = 100
SHOWN = 4
RECENT = 3
SHOWN_CORRECTIONS = 2
RECENT_WINDOW = timedelta(days=2)
RECENT_LIMIT = 300


class Learner:
    def __init__(self, reader, hub, *, clock, log=print, sleep=asyncio.sleep, pause=1.0):
        self.reader = reader
        self.hub = hub
        self.clock = clock
        self.log = log
        self.sleep = sleep
        self.pause = pause
        self.index = examples.Index([])
        self.corrections = examples.Index([])
        self.pending = set()
        self.exclude = set()
        self.newest = None
        self.mined_at = None

    async def refresh(self):
        data = await self.hub.examples() or {}
        self.index = examples.Index(data.get("examples") or [])
        self.corrections = examples.Index([{**c, "recruiterText": c.get("situation")} for c in data.get("corrections") or []])
        self.exclude = set(data.get("exclude") or [])
        self.newest = _parse(data.get("newest"))
        return len(self.index)

    def _since(self, now):
        oldest = now - timedelta(days=FIRST_DAYS)
        last = self.mined_at or self.newest
        return max(oldest, last - OVERLAP) if last else oldest

    async def mine(self, chat_ids):
        """Read the owner's answers since the last pass. @returns how many new pairs the hub kept."""
        await self.refresh()
        now = self.clock()
        since = self._since(now)
        added = 0
        for chat_id in sorted(chat_ids):
            try:
                messages = await self.reader.messages_since(chat_id, since, limit=MINE_LIMIT)
                pairs = examples.mine_pairs(chat_id, messages, self.exclude, now)
                for start in range(0, len(pairs), BATCH):
                    added += int((await self.hub.add_examples(pairs[start:start + BATCH])).get("added") or 0)
            except Exception as err:  # noqa: BLE001 - one unreadable chat must not stop the rest
                self.log(f"[RA] learning: chat {chat_id} skipped: {type(err).__name__}")
            await self.sleep(self.pause)
        self.mined_at = now
        if added:
            await self.refresh()
        self.log(f"[RA] learning: {added} new answers of yours from {len(chat_ids)} chats; {len(self.index)} in all")
        return added

    def owner_wrote(self, chat_id):
        """The owner (or the assistant) wrote in a watched chat: read it again at the next short pass."""
        self.pending.add(chat_id)

    async def mine_recent(self):
        """Learn at once: the chats the owner wrote in since the last pass. @returns how many new pairs."""
        if not self.pending:
            return 0
        chats, self.pending = sorted(self.pending), set()
        await self.refresh()
        now = self.clock()
        added = 0
        for chat_id in chats:
            try:
                messages = await self.reader.messages_since(chat_id, now - RECENT_WINDOW, limit=RECENT_LIMIT)
                pairs = examples.mine_pairs(chat_id, messages, self.exclude, now)
                if pairs:
                    added += int((await self.hub.add_examples(pairs)).get("added") or 0)
                # An answer of the last 15 minutes is not taken yet: this chat is read again next time.
                if any(m.from_owner and m.date and m.date > now - examples.FRESH for m in messages):
                    self.pending.add(chat_id)
            except Exception as err:  # noqa: BLE001 - one unreadable chat must not stop the rest
                self.log(f"[RA] learning at once: chat {chat_id} skipped: {type(err).__name__}")
                self.pending.add(chat_id)
        if added:
            await self.refresh()
            self.log(f"[RA] learning at once: {added} new answers of yours")
        return added

    def similar_text(self, chat_id, history):
        """The owner's past answers most like the newest messages, and his corrections, for the prompt."""
        if not (len(self.index) or len(self.corrections)) or not history:
            return ""
        theirs = [m for m in history if not m.from_owner][-RECENT:]
        query = " ".join(m.text or "" for m in theirs)
        oldest = min(m.id for m in history)

        def keep(e):
            # Not what the model already sees in this chat's own history.
            return not (str(e.get("chatId")) == str(chat_id) and int(e.get("ownerMessageId") or 0) >= oldest)

        return (prompts.corrections_text(self.corrections.top(query, SHOWN_CORRECTIONS, keep))
                + prompts.examples_text(self.index.top(query, SHOWN, keep)))


def _parse(value):
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")) if value else None
    except ValueError:
        return None
