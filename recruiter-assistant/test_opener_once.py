"""8 December 2026: one post in two groups, both drafts approved, the same opening sent twice.

Right before an opening goes out, the author's chat is read: the same post from the owner in
the last day means it is not sent again. Made-up chats and posts.
"""
import unittest
from datetime import datetime, timedelta, timezone

from chat_message import ChatMessage
from outbox import Outbox

NOW = datetime(2026, 12, 8, 21, 30, tzinfo=timezone.utc)
GROUP_A, GROUP_B = -100777, -100888
AUTHOR = 601
POST = "Company driver\n4 yrs exp, 80 cpm, OTR"


class Reader:
    """Two groups with the same post, and the author's chat, which an opening adds to."""

    def __init__(self, chat=None, fail=False):
        self.groups = {GROUP_A: {40: POST}, GROUP_B: {12: POST, 13: "Company driver, 9 yrs, 82 cpm"}}
        self.chat = list(chat or [])
        self.fail = fail

    async def by_ids(self, chat_id, ids):
        if self.fail:
            raise ConnectionError("down")
        return [ChatMessage(id=i, chat_id=chat_id, text=self.groups[chat_id][i]) if i in self.groups[chat_id] else None for i in ids]

    async def history(self, chat_id, limit=20):
        assert chat_id == AUTHOR
        return self.chat[-limit:]


class Sender:
    def __init__(self, reader):
        self.reader = reader
        self.calls = []

    async def opener(self, group_id, post_id, messages):
        self.calls.append((group_id, post_id))
        n = len(self.reader.chat) + 100
        self.reader.chat += [
            ChatMessage(id=n, chat_id=AUTHOR, text=messages[0], from_owner=True, date=NOW),
            ChatMessage(id=n + 1, chat_id=AUTHOR, text=self.reader.groups[group_id][post_id], from_owner=True,
                        date=NOW, forwarded=True),
        ]
        return [n, n + 1]


class Hub:
    def __init__(self, items):
        self.items, self.results = items, []

    async def approved(self):
        items, self.items = self.items, []
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append((event_id, outcome, error))


def opener(id_, group, post_id):
    return {"id": id_, "source": "scan", "action": "reply", "chatId": str(group), "messageIds": [str(post_id)],
            "draft": {"messages": ["Hello", "still available?"], "message_id": post_id, "author_id": str(AUTHOR)}}


class OpenerOnceTest(unittest.IsolatedAsyncioTestCase):
    async def run_items(self, reader, *items):
        self.sender, self.hub = Sender(reader), Hub(list(items))
        await Outbox(reader, self.sender, self.hub, log=lambda *_: None, clock=lambda: NOW).run_once()

    async def test_both_drafts_approved_the_second_is_not_sent(self):
        await self.run_items(Reader(), opener("1", GROUP_A, 40), opener("2", GROUP_B, 12))
        self.assertEqual(self.sender.calls, [(GROUP_A, 40)])
        self.assertEqual(self.hub.results[0][1], "sent")
        self.assertEqual(self.hub.results[1][1], "failed")
        self.assertIn("this post is already in your chat with the recruiter (#101, 21:30 UTC)", self.hub.results[1][2])

    async def test_a_chat_that_already_has_the_post_gets_nothing_new(self):
        earlier = ChatMessage(id=9, chat_id=AUTHOR, text=POST, from_owner=True, date=NOW - timedelta(hours=3), forwarded=True)
        await self.run_items(Reader([earlier]), opener("3", GROUP_B, 12))
        self.assertEqual(self.sender.calls, [])

    async def test_another_post_an_old_one_or_the_recruiters_own_words_do_not_stop_it(self):
        old = ChatMessage(id=8, chat_id=AUTHOR, text=POST, from_owner=True, date=NOW - timedelta(hours=25), forwarded=True)
        theirs = ChatMessage(id=9, chat_id=AUTHOR, text=POST, date=NOW - timedelta(hours=1))
        await self.run_items(Reader([old, theirs]), opener("4", GROUP_B, 12), opener("5", GROUP_B, 13))
        self.assertEqual(self.sender.calls, [(GROUP_B, 12), (GROUP_B, 13)])

    async def test_not_being_able_to_read_does_not_stop_it(self):
        await self.run_items(Reader(fail=True), opener("6", GROUP_A, 40))
        self.assertEqual(self.sender.calls, [(GROUP_A, 40)])


if __name__ == "__main__":
    unittest.main()
