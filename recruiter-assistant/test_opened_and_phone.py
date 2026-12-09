"""Chats it opened itself are read (migration 0124); a recruiter's later driver phone goes into the HIRING card.

Made-up chats, people and numbers.
"""
import json
import unittest
from datetime import timedelta

import catchup
import decisions
import phones
import pipeline as pl
from chat_message import ChatMessage
from outbox import Outbox
from sender import SendError, Sender
from test_pipeline import DM, OPEN, FakeBrain, FakeHub, FakeReader, msg

RECRUITER = 601
HIRING = -100777
OLD = OPEN - timedelta(hours=3)


def card(i, name="DOE JOHN", link="https://t.me/rec_ali", phone=None, owner=True):
    lines = ["Company driver - 80 CPM", "", name] + ([phone] if phone else []) + ["3 yrs of exp", "", "3rd party's referral"]
    return ChatMessage(id=i, chat_id=HIRING, text="\n".join(lines), from_owner=owner, date=OPEN, links=(link,))


class CatchUpTest(unittest.TestCase):
    def test_where_reading_starts(self):
        self.assertEqual(catchup.start_point([], OPEN), (0, False))
        old = [msg(1, DM, "hi", date=OLD), msg(2, DM, "there?", date=OLD)]
        self.assertEqual(catchup.start_point(old, OPEN), (2, False), "nothing recent: from the newest on")
        opened = [msg(5, DM, "Hello", owner=True, date=OPEN - timedelta(minutes=3)),
                  msg(6, DM, "Hi, where are you located?", date=OPEN - timedelta(minutes=2))]
        self.assertEqual(catchup.start_point(opened, OPEN), (5, True), "the reply after the opening is answered")
        answered = opened + [msg(7, DM, "Aurora IL", owner=True)]
        self.assertEqual(catchup.start_point(answered, OPEN), (7, False))


class OpenedChatsTest(unittest.IsolatedAsyncioTestCase):
    async def test_a_chat_it_opened_is_read_and_the_reply_answered(self):
        reader, hub, brain = FakeReader(), FakeHub(openedChatIds=[str(RECRUITER)]), FakeBrain()
        reader.private.add(RECRUITER)
        reader.chats[RECRUITER] = [msg(5, RECRUITER, "Hello", owner=True), msg(6, RECRUITER, "Hi, where are you located?")]
        p = pl.Pipeline(reader, brain, hub, clock=lambda: OPEN, log=lambda *_: None)
        await p.load()
        self.assertIn(RECRUITER, p.watched_ids())
        await p.tick()
        self.assertEqual(hub.events[-1]["chatId"], str(RECRUITER))
        self.assertEqual(hub.events[-1]["messageIds"], ["6"])

    async def test_an_opening_just_sent_is_read_at_once_after_its_last_message(self):
        reader, hub = FakeReader(), FakeHub()
        p = pl.Pipeline(reader, FakeBrain(), hub, clock=lambda: OPEN, log=lambda *_: None)
        await p.load()
        await p.note_opened(RECRUITER, 12)
        self.assertIn(RECRUITER, p.watched_ids())
        self.assertEqual(hub.cursor_store[str(RECRUITER)], 12)

    async def test_the_outbox_says_which_chat_it_opened_and_a_failure_there_changes_nothing(self):
        class Sent:
            async def opener(self, group_id, post_id, messages):
                return [101, None, 103]

        class Hub:
            results = []

            async def approved(self):
                return [{"id": "4", "source": "scan", "chatId": "-1009", "action": "reply",
                         "draft": {"messages": ["Hello"], "message_id": 55, "author_id": str(RECRUITER)}}]

            async def result(self, *args):
                self.results.append(args)

        opened = []

        async def on_opened(chat_id, last):
            opened.append((chat_id, last))
            raise RuntimeError("boom")

        hub = Hub()
        await Outbox(None, Sent(), hub, log=lambda *_: None, on_opened=on_opened).run_once()
        self.assertEqual(opened, [(RECRUITER, 103)])
        self.assertEqual(hub.results[0][1], "sent")


class PhoneRulesTest(unittest.TestCase):
    def test_only_a_us_number_in_one_form(self):
        self.assertEqual(phones.normalize("313.555.0142"), "(313) 555-0142")
        self.assertEqual(phones.normalize("+1 (313) 555 0142"), "(313) 555-0142")
        for bad in ("+998 90 000 00 00", "123-456-7890", "555-0142", ""):
            self.assertIsNone(phones.normalize(bad), bad)

    def test_which_card(self):
        ali = card(10)
        self.assertEqual(phones.pick_card([ali, card(11, link="https://t.me/someone_else")], 42, "rec_ali", "John Doe")[0], ali)
        self.assertEqual(phones.pick_card([card(12, link="tg://user?id=42")], 42, "", "DOE JOHN")[0].id, 12)
        two = [card(13, "DOE JOHN"), card(14, "ROE JANE")]
        self.assertEqual(phones.pick_card(two, 42, "rec_ali", "Jane Roe")[0].id, 14)
        self.assertIsNone(phones.pick_card(two, 42, "rec_ali", "")[0], "no name: ask")
        self.assertIsNone(phones.pick_card([card(16, owner=False)], 42, "rec_ali", "John Doe")[0], "not the owner's")

    def test_never_another_drivers_card_and_nothing_when_the_phone_is_already_there(self):
        # 9 December 2026: the right card had its phone already; the only card without one was another driver's.
        other = card(20, "ROE JANE")
        his = card(21, "DOE JOHN", phone="(313) 555-0142")
        found, _, already = phones.pick_card([other, his], 42, "rec_ali", "John Doe")
        self.assertIsNone(found)
        self.assertEqual(already.id, 21)
        self.assertIsNone(phones.pick_card([other], 42, "rec_ali", "John Doe")[0], "a name that matches no card: ask")
        newest = phones.pick_card([card(22, "DOE JOHN"), card(23, "DOE JOHN")], 42, "rec_ali", "John Doe")[0]
        self.assertEqual(newest.id, 23, "the newest card with his name")

    def test_one_line_after_the_name_and_nothing_else(self):
        plain = card(10).text
        html_text = plain.replace("3rd party's referral", '<a href="https://t.me/rec_ali">3rd party\'s referral</a>')
        out = phones.with_phone_html(plain, html_text, "3135550142")
        self.assertEqual(out.split("\n"), ["Company driver - 80 CPM", "", "DOE JOHN", "(313) 555-0142", "3 yrs of exp", "",
                                           '<a href="https://t.me/rec_ali">3rd party\'s referral</a>'])
        self.assertIsNone(phones.with_phone_html(card(1, phone="(313) 555-0199").text, html_text, "3135550142"))
        self.assertIsNone(phones.with_phone_html("hello", "hello", "3135550142"))


class Reader:
    def __init__(self, posts):
        self.posts = posts

    async def search(self, chat_id, query, limit):
        return self.posts


class AttachTest(unittest.IsolatedAsyncioTestCase):
    async def attach(self, decision, posts=(), hiring=str(HIRING)):
        return await phones.attach(decision, reader=Reader(list(posts)), settings={"hiringChatId": hiring},
                                   recruiter_id=42, username="rec_ali")

    async def test_only_a_phone_in_the_new_messages_and_nothing_when_the_card_has_it(self):
        def d():
            return {"action": "silent", "messages": [], "actions": [], "confidence": 92,
                    "driver_phone": {"phone": "(313) 555-0142", "driver": "DOE JOHN"}}
        posts = [card(10)]
        old = await phones.attach(d(), reader=Reader(posts), settings={"hiringChatId": str(HIRING)}, recruiter_id=42,
                                  username="rec_ali", new_texts=["thanks, will send the rest tomorrow"])
        self.assertEqual(old["actions"], [], "the phone was said earlier: not proposed again")
        new = await phones.attach(d(), reader=Reader(posts), settings={"hiringChatId": str(HIRING)}, recruiter_id=42,
                                  username="rec_ali", new_texts=["his number +1 313 555 0142"])
        self.assertEqual(new["actions"][0]["card_id"], 10)
        already = await self.attach(d(), [card(11, "ROE JANE"), card(12, phone="(313) 555-0142")])
        self.assertEqual((already["action"], already["actions"]), ("silent", []), "his card has it: nothing, no question")

    async def test_the_phone_becomes_an_edit_of_the_one_card(self):
        d = {"action": "reply", "messages": ["thanks bro"], "actions": [], "confidence": 92,
             "driver_phone": {"phone": "(313) 555-0142", "driver": "DOE JOHN"}}
        out = await self.attach(d, [card(10)])
        self.assertEqual(out["actions"], [{"type": "add_phone", "to": str(HIRING), "card_id": 10,
                                           "phone": "(313) 555-0142", "driver": "DOE JOHN"}])
        self.assertNotIn("driver_phone", out)

    async def test_what_goes_to_the_owner_instead(self):
        base = {"action": "silent", "messages": [], "actions": [], "confidence": 92}
        cases = {
            "not a US number": ({**base, "driver_phone": {"phone": None, "driver": "DOE JOHN"}}, [card(10)], str(HIRING)),
            "no HIRING chat": ({**base, "driver_phone": {"phone": "(313) 555-0142", "driver": ""}}, [card(10)], None),
            "could not tell which": ({**base, "driver_phone": {"phone": "(313) 555-0142", "driver": ""}},
                                     [card(10, "DOE JOHN"), card(11, "ROE JANE")], str(HIRING)),
        }
        for words, (decision, posts, hiring) in cases.items():
            with self.subTest(words):
                out = await self.attach(decision, posts, hiring)
                self.assertEqual(out["action"], "ask_owner")
                self.assertIn(words, out["reason"])


class ModelAnswerTest(unittest.TestCase):
    def test_the_models_phone_is_normalized_or_marked_not_us(self):
        def answer(phone):
            return json.dumps({"action": "silent", "messages": [], "actions": [], "reason": "phone", "confidence": 95,
                               "driver_phone": {"phone": phone, "driver": "Doe John"}})

        self.assertEqual(decisions.finalize_chat(answer("313-555-0142"))["driver_phone"], {"phone": "(313) 555-0142", "driver": "Doe John"})
        self.assertIsNone(decisions.finalize_chat(answer("+998 90 000 0000"))["driver_phone"]["phone"])
        self.assertNotIn("driver_phone", decisions.finalize_chat(answer("")))


class FakeMsg:
    def __init__(self, text, out=True):
        self.message, self.out, self.entities = text, out, []


class FakeClient:
    def __init__(self, message):
        self.message, self.edits = message, []

    async def get_messages(self, chat, ids=None):
        return self.message

    async def edit_message(self, chat, message_id, text, parse_mode=None):
        self.edits.append((chat, message_id, text, parse_mode))


class SenderEditTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_card_is_read_again_and_only_one_line_is_added(self):
        client = FakeClient(FakeMsg(card(10).text))
        ids = await Sender(client, unparse=lambda text, entities: text).add_phone(HIRING, 10, "(313) 555-0142")
        self.assertEqual(ids, [10])
        self.assertEqual(client.edits[0][2].split("\n")[2:4], ["DOE JOHN", "(313) 555-0142"])
        self.assertEqual(client.edits[0][3], "html")

    async def test_not_the_owners_or_already_with_a_phone_edits_nothing(self):
        for message in (FakeMsg(card(10).text, out=False), FakeMsg(card(10, phone="(313) 555-0199").text), None):
            client = FakeClient(message)
            with self.assertRaises(SendError):
                await Sender(client, unparse=lambda t, e: t).add_phone(HIRING, 10, "(313) 555-0142")
            self.assertEqual(client.edits, [])


class OutboxPhoneTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_edit_goes_only_to_an_allowed_hiring_chat(self):
        class S:
            calls = []

            async def add_phone(self, to, card_id, phone):
                self.calls.append((to, card_id, phone))
                return [card_id]

        class Resolve:
            async def resolve(self, target):
                return int(target)

        class Hub:
            def __init__(self):
                self.results = []

            async def approved(self):
                return [{"id": "9", "source": "chat", "chatId": "501", "action": "silent",
                         "draft": {"messages": [], "actions": [{"type": "add_phone", "to": str(HIRING), "card_id": 10,
                                                                "phone": "(313) 555-0142", "driver": "DOE JOHN"}]}}]

            async def result(self, *args):
                self.results.append(args)

        for allowed, outcome in (({HIRING}, "sent"), (set(), "failed")):
            sender, hub = S(), Hub()
            S.calls = []
            await Outbox(Resolve(), sender, hub, log=lambda *_: None, allowed_ids=lambda a=allowed: set(a)).run_once()
            self.assertEqual(hub.results[0][1], outcome)
            self.assertEqual(len(S.calls), 1 if outcome == "sent" else 0)


if __name__ == "__main__":
    unittest.main()
