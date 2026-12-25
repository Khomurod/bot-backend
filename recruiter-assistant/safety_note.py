"""After a driver is posted to HIRING, his recruiter is told "checking with safety" (25 December 2026).

The owner: "even when a recruiter sends a driver, after the post to HIRING it does not tell that recruiter
it is checking". docs/architecture/recruiter-assistant-chat.md → The recruiter is told.

- Fixed words, no model, once per post, right after the post went out on the owner's ✅ (its preview says so).
  Never on a timer: a holding "checking" at 30 minutes was removed on 9 December 2026.
- Only in the chat the documents came from, as a reply to them, and only when that chat is one the assistant
  talks in: the recruiter's own private chat, or a group where the recruiter posted them. Never in a group
  it only scans for offers.
- Not when the owner (or the assistant) already said so there after the documents, within the last hour.
- It answers nothing the recruiter asked, so it is not the owner's answer: `ids` keeps what it wrote, and
  the pipeline, the outbox and the Safety relay look past those messages. Otherwise a waiting draft would
  be retired, or a question asked a second earlier would never be answered.
- The post is in HIRING whatever happens here: a failure is said on the owner's notice, never retried.
"""
import re
from datetime import datetime, timedelta, timezone

TEXT = "checking with safety"
SAID = re.compile(r"\bcheck+ing\b|\bwill check\b|\b(?:to|with) safety\b", re.IGNORECASE)
WITHIN = timedelta(hours=1)
HISTORY = 40


def already_said(history, papers, now):
    """Whether the owner's side already said it is being checked: after the documents, within the hour."""
    after = max(papers, default=0)
    return any(m.from_owner and not m.forwarded and m.id > after and m.date and now - m.date <= WITHIN
               and SAID.search(m.text or "") for m in history)


def documents(post):
    return [int(i) for group in post.get("groups") or [] for i in group]


class SafetyNote:
    """Whether the recruiter should be told, and which messages are this note. The outbox does the writing."""

    def __init__(self, reader, *, ids=None, watched_ids=lambda: set(), clock=lambda: datetime.now(timezone.utc)):
        self.reader, self.watched_ids, self.clock = reader, watched_ids, clock
        self.ids = ids if ids is not None else set()
        self.writing = set()

    def mine(self, chat_id, message_id):
        """Whether an outgoing message is this note. Telegram may report it before the send call returns."""
        return chat_id in self.writing or (chat_id, message_id) in self.ids

    async def due(self, post):
        """Whether the chat the documents came from should be told now."""
        chat_id = int(post["from_chat"])
        if chat_id not in self.watched_ids() or not await self._from_recruiter(chat_id, post):
            return False
        return not already_said(await self.reader.history(chat_id, HISTORY), documents(post), self.clock())

    async def _from_recruiter(self, chat_id, post):
        """The recruiter's private chat, or a group where the recruiter posted the documents."""
        recruiter = int((post.get("recruiter") or {}).get("id") or 0)
        if chat_id > 0:
            return chat_id == recruiter
        first = documents(post)[:1]
        found = await self.reader.by_ids(chat_id, first) if first else []
        return bool(found and found[0] is not None and found[0].sender_id == recruiter)
