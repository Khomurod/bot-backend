"""Stage 3: send what the owner approved, after one last look at the chat.

No Telethon here (sender.py does the writing), so the tests drive it with
fakes. For each approved draft the hub hands over (claimed once, within the
owner's hourly cap):

- A reply in a chat is sent only if the chat is where the decision left it:
  its newest message is still the recruiter's message the draft answers.
  If the owner answered meanwhile, or the recruiter wrote again, it is
  reported `stale` and nothing is sent: the next message gets a fresh draft.
- An opening message to a post's author (from a group scan) is sent as
  approved: the first message, the forwarded post, the rest.
- Whatever happens is reported to the hub, which tells the owner. A failure
  is never retried by itself: the owner decides again.
"""


class Outbox:
    def __init__(self, reader, sender, hub, log=print):
        self.reader = reader
        self.sender = sender
        self.hub = hub
        self.log = log

    async def run_once(self):
        items = await self.hub.approved()
        for item in items:
            outcome, error = await self._send(item)
            try:
                await self.hub.result(item["id"], outcome, error)
            except Exception as err:  # noqa: BLE001 - the hub gives an unreported claim back as failed
                self.log(f"[RA] could not report draft {item.get('id')}: {type(err).__name__}")
        return len(items)

    async def _send(self, item):
        draft = item.get("draft") or {}
        messages = [m for m in draft.get("messages") or [] if str(m).strip()]
        if not messages:
            return "failed", "the draft has no message"
        try:
            if draft.get("message_id"):
                await self.sender.opener(int(item["chatId"]), int(draft["message_id"]), messages)
                return "sent", None
            chat_id = int(item["chatId"])
            if not await self._still_current(chat_id, item.get("messageIds") or []):
                return "stale", None
            await self.sender.reply(chat_id, messages)
            return "sent", None
        except Exception as err:  # noqa: BLE001 - reported to the owner in words, never retried
            self.log(f"[RA] sending draft {item.get('id')} failed: {type(err).__name__}")
            return "failed", f"Telegram refused it ({type(err).__name__})"

    async def _still_current(self, chat_id, message_ids):
        answered = max((int(i) for i in message_ids), default=0)
        history = await self.reader.history(chat_id, 5)
        if not history:
            return False
        newest = history[-1]
        return newest.id == answered and not newest.from_owner
