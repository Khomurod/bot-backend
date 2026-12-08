"""Learning from the owner's own past answers (migration 0120).

No Telethon here: the reader and the hub are handed in, so the tests drive it
with fakes. docs/architecture/recruiter-assistant.md → Learning.

- mine(): once at start and then once a day, read the owner's chats with
  recruiters (the "watch" chats) since the last pass (90 days the first time),
  find the pairs "they wrote → the owner answered" (examples.py) and hand them
  to the hub, which keeps each one once. Reading leaves the owner's unread
  counters as they were; nothing is written to Telegram.
- similar_text(): for a new message, how the owner answered the most similar
  ones before, ready for the model's prompt.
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


class Learner:
    def __init__(self, reader, hub, *, clock, log=print, sleep=asyncio.sleep, pause=1.0):
        self.reader = reader
        self.hub = hub
        self.clock = clock
        self.log = log
        self.sleep = sleep
        self.pause = pause
        self.index = examples.Index([])
        self.exclude = set()
        self.newest = None
        self.mined_at = None

    async def refresh(self):
        data = await self.hub.examples() or {}
        self.index = examples.Index(data.get("examples") or [])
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

    def similar_text(self, chat_id, history):
        """The owner's past answers most like the newest messages, for the prompt ("" when none)."""
        if not len(self.index) or not history:
            return ""
        theirs = [m for m in history if not m.from_owner][-RECENT:]
        query = " ".join(m.text or "" for m in theirs)
        oldest = min(m.id for m in history)

        def keep(e):
            # Not what the model already sees in this chat's own history.
            return not (str(e.get("chatId")) == str(chat_id) and int(e.get("ownerMessageId") or 0) >= oldest)

        return prompts.examples_text(self.index.top(query, SHOWN, keep))


def _parse(value):
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")) if value else None
    except ValueError:
        return None
