"""Stage 3: what the owner approved is sent once, after a last look at the chat. Made-up chats."""
import unittest
from datetime import datetime, timezone

from chat_message import ChatMessage
from outbox import Outbox
from sender import SendError, Sender

DM = 501
GROUP = -100888


def msg(i, chat, owner=False):
    return ChatMessage(id=i, chat_id=chat, text="x", from_owner=owner, date=datetime(2026, 12, 8, tzinfo=timezone.utc))


class FakeReader:
    def __init__(self, history):
        self.chats = {DM: history}

    async def resolve(self, target):
        if str(target).lstrip("-").isdigit():
            return int(target)
        if target == "@dispatch_john":
            return 424242
        raise ValueError("unknown")

    async def history(self, chat_id, limit=20):
        return self.chats[chat_id][-limit:]


class FakeSender:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    async def reply(self, chat_id, messages):
        if self.fail:
            raise RuntimeError("flood")
        self.calls.append(("reply", chat_id, messages))
        return [900 + len(self.calls) * 10 + i for i in range(len(messages))]

    async def opener(self, group_id, post_id, messages):
        self.calls.append(("opener", group_id, post_id, messages))
        return [700, None, 701][: len(messages) + 1]

    async def forward(self, to, from_chat, message_ids):
        self.calls.append(("forward", to, from_chat, message_ids))
        return [800 + i for i in range(len(message_ids))]


class FakeHub:
    def __init__(self, items):
        self.items = items
        self.results = []

    async def approved(self):
        items, self.items = self.items, []
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append((event_id, outcome, error))
        self.sent = sent


def item(id_, **over):
    base = {"id": id_, "source": "chat", "chatId": str(DM), "messageIds": ["7"], "draft": {"messages": ["got you"]}}
    base.update(over)
    return base


class OutboxTest(unittest.IsolatedAsyncioTestCase):
    async def run_with(self, history, items, sender=None, allowed=frozenset({424242}), contacts=frozenset({424242})):
        self.sender = sender or FakeSender()
        self.hub = FakeHub(items)
        await Outbox(FakeReader(history), self.sender, self.hub, log=lambda *_: None, allowed_ids=lambda: set(allowed),
                     may_forward=lambda source, to, chat: to in contacts and source in (chat, 777777)).run_once()

    async def test_extra_actions_go_to_allowed_chats_in_order(self):
        draft = {"messages": [], "actions": [
            {"type": "forward", "to": "@dispatch_john", "from_chat": str(DM), "message_ids": [5, 6]},
            {"type": "send", "to": "424242", "messages": ["approved by safety"]},
        ]}
        await self.run_with([msg(7, DM)], [item("8", draft=draft)])
        self.assertEqual(self.sender.calls, [("forward", 424242, DM, [5, 6]), ("reply", 424242, ["approved by safety"])])
        # Every message it put in Telegram is reported, so it is never learned from as the owner's words.
        self.assertEqual(self.hub.sent, [
            {"chatId": "424242", "messageId": "800"}, {"chatId": "424242", "messageId": "801"},
            {"chatId": "424242", "messageId": "920"},
        ])
        self.assertEqual(self.hub.results[0][1], "sent")

    async def test_documents_go_only_where_the_rule_allows_at_send_time(self):
        hiring = 777777
        for source, to in ((hiring, DM), (502, 424242), (DM, hiring)):
            draft = {"messages": [], "actions": [{"type": "forward", "to": str(to), "from_chat": str(source), "message_ids": [5]}]}
            await self.run_with([msg(7, DM)], [item("8", draft=draft)], allowed=frozenset({424242, hiring}))
            self.assertEqual(self.sender.calls, [], (source, to))
            self.assertEqual(self.hub.results[0][1], "failed")

    async def test_a_hiring_post_never_writes_its_caption_into_the_recruiters_chat(self):
        draft = {"messages": ["Company driver - 80 CPM"], "actions": [
            {"type": "send", "to": "424242", "messages": ["Company driver - 80 CPM"]}]}
        await self.run_with([msg(7, DM)], [item("10", action="post_hiring", draft=draft)])
        self.assertEqual(self.sender.calls, [("reply", 424242, ["Company driver - 80 CPM"])])

    async def test_a_recipient_not_allowed_at_send_time_is_refused(self):
        draft = {"messages": [], "actions": [{"type": "send", "to": "@dispatch_john", "messages": ["x"]}]}
        await self.run_with([msg(7, DM)], [item("9", draft=draft)], allowed=frozenset())
        self.assertEqual(self.sender.calls, [])
        self.assertEqual(self.hub.results[0][1], "failed")
        self.assertIn("not a chat you allowed", self.hub.results[0][2])

    async def test_a_reply_is_sent_while_the_chat_is_where_the_draft_left_it(self):
        await self.run_with([msg(6, DM, owner=True), msg(7, DM)], [item("1")])
        self.assertEqual(self.sender.calls, [("reply", DM, ["got you"])])
        self.assertEqual(self.hub.results, [("1", "sent", None)])

    async def test_the_owner_answered_meanwhile_so_nothing_is_sent(self):
        await self.run_with([msg(7, DM), msg(8, DM, owner=True)], [item("2")])
        self.assertEqual(self.sender.calls, [])
        self.assertEqual(self.hub.results, [("2", "stale", None)])

    async def test_the_recruiter_wrote_again_so_nothing_is_sent(self):
        await self.run_with([msg(7, DM), msg(9, DM)], [item("3")])
        self.assertEqual(self.sender.calls, [])
        self.assertEqual(self.hub.results[0][1], "stale")

    async def test_an_opener_goes_to_the_posts_author(self):
        await self.run_with([], [item("4", chatId=str(GROUP), draft={"messages": ["Hello", "still available?"], "message_id": 55})])
        self.assertEqual(self.sender.calls, [("opener", GROUP, 55, ["Hello", "still available?"])])
        self.assertEqual(self.hub.results[0][1], "sent")

    async def test_a_failure_is_reported_in_words_and_not_retried(self):
        await self.run_with([msg(7, DM)], [item("5")], sender=FakeSender(fail=True))
        self.assertEqual(self.hub.results[0][1], "failed")
        self.assertIn("RuntimeError", self.hub.results[0][2])
        self.assertEqual(self.hub.items, [])


class FakeMessage:
    def __init__(self, id_):
        self.id = id_


class FakePost:
    sender_id = 900

    async def get_input_sender(self):
        return "author-peer"


class FakeClient:
    def __init__(self, post=True):
        self.calls = []
        self.post = post
        self.next_id = 100

    async def send_message(self, peer, text, reply_to=None):
        self.next_id += 1
        self.calls.append(("send", peer, text) if reply_to is None else ("send", peer, text, reply_to))
        return FakeMessage(self.next_id)

    async def forward_messages(self, peer, message_id, from_peer=None):
        self.calls.append(("forward", peer, message_id, from_peer))
        return FakeMessage(999)

    async def get_messages(self, chat, ids=None):
        return FakePost() if self.post else None

    async def get_input_entity(self, peer):
        return peer

    async def __call__(self, request):
        self.calls.append(("unread", type(request).__name__))


async def no_sleep(_seconds):
    return None


class SenderTest(unittest.IsolatedAsyncioTestCase):
    async def test_reply_sends_in_order(self):
        client = FakeClient()
        sent = await Sender(client, sleep=no_sleep).reply(DM, ["a", "b"])
        self.assertEqual([c for c in client.calls if c[0] == "send"], [("send", DM, "a"), ("send", DM, "b")])
        self.assertEqual(len(sent), 2)

    async def test_opener_is_first_message_then_the_forward_then_the_rest(self):
        client = FakeClient()
        await Sender(client, sleep=no_sleep).opener(GROUP, 55, ["Hello", "still available?"])
        kinds = [c[:3] for c in client.calls if c[0] in ("send", "forward")]
        self.assertEqual(kinds, [("send", "author-peer", "Hello"), ("forward", "author-peer", 55), ("send", "author-peer", "still available?")])

    async def test_a_post_that_is_gone_is_an_error_not_a_guess(self):
        with self.assertRaises(SendError):
            await Sender(FakeClient(post=False), sleep=no_sleep).opener(GROUP, 55, ["Hello"])


if __name__ == "__main__":
    unittest.main()
