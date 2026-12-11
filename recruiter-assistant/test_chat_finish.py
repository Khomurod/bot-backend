"""11 December 2026: a conversation's decision on its way to the record. The HIRING post from the
recruiter's documents (a preview, once per driver), documents for a driver already posted, and the
outbox posting them under his card. Made-up chats, people and drivers.
"""
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace as NS

import chat_finish
from chat_message import ChatMessage
from outbox import Outbox

NOW = datetime(2026, 12, 11, 15, 0, tzinfo=timezone.utc)
CHAT, HIRING = 501, -100555
SETTINGS = {"hiringChatId": str(HIRING), "maxCpm": 85, "minExperienceYears": 2, "maxDriverAge": 60, "maxPercentPay": 30,
            "hiringTagText": "please check @safety_x", "rulesText": "rules"}


def msg(i, text="", media="", owner=False):
    return ChatMessage(id=i, chat_id=CHAT, text=text, media=media, from_owner=owner, sender_id=601, sender_name="Rec",
                       sender_username="rec_ali", date=NOW)


def card(i, name):
    text = f"Company driver - 80 CPM\n\n{name}\n3 yrs of exp\n\n3rd party's referral"
    return ChatMessage(id=i, chat_id=HIRING, text=text, from_owner=True, links=("https://t.me/rec_ali",), date=NOW)


class Reader:
    def __init__(self, cards=()):
        self.cards = list(cards)
        self.chat = [msg(5, media="photo"), msg(6, media="photo"), msg(7, media="photo")]

    async def search(self, chat_id, query, limit=30):
        return self.cards

    async def history(self, chat_id, limit=20):
        return []

    async def by_ids(self, chat_id, ids):
        found = {m.id: m for m in self.chat}
        return [found.get(i) for i in ids]

    async def person(self, user_id):
        return {"id": 601, "name": "Rec", "username": "rec_ali"}

    async def chat_brief(self, chat_id):
        return {"id": chat_id, "title": "HIRING" if chat_id == HIRING else "Rec", "username": "", "is_private": chat_id > 0}

    async def thumbnail(self, chat_id, message_id, max_bytes):
        return b"jpg"


class Hub:
    def __init__(self):
        self.events = []

    async def record(self, event):
        self.events.append(event)
        return {"inserted": True, "notified": True}


def finisher(cards=()):
    import hiring_context
    reader = Reader(cards)
    p = NS(reader=reader, hub=Hub(), settings=dict(SETTINGS), brain=object(), charge=lambda c: None,
           budget_ok=lambda: True, log=lambda *_: None)
    p.hiring_cards = hiring_context.HiringCards(reader)
    return chat_finish.ChatFinish(p), p


PLAN = {"last_name": "Doe", "first_name": "John", "birth_year": 1985, "years_of_experience": 5, "cpm": 80, "percent": 0,
        "message_ids": [5, 6, 7]}


class HiringFromChatTest(unittest.IsolatedAsyncioTestCase):
    async def finish(self, f, decision):
        history = [msg(4, "here are his docs"), msg(5, media="photo")]
        return await f.finish(decision, chat_id=CHAT, info={"title": "Rec", "is_private": True}, history=history,
                              new=history, theirs=history[0], hiring_text="")

    async def test_the_documents_become_one_hiring_preview_per_driver(self):
        f, p = finisher()
        decision = {"action": "reply", "messages": ["sending to safety"], "actions": [], "reason": "fits", "hiring_post": dict(PLAN)}
        out, _ = await self.finish(f, decision)
        self.assertNotIn("hiring_post", out, "the plan (with the birth year) is never recorded")
        event = p.hub.events[0]
        self.assertEqual((event["source"], event["action"]), ("chat", "post_hiring"))
        self.assertTrue(event["draft"]["hiring"]["captionText"].startswith("Company driver - 80 CPM\n\nDOE JOHN\n5 yrs of exp"))
        self.assertNotIn("1985", repr(event))
        await self.finish(f, {**decision, "hiring_post": dict(PLAN)})
        self.assertEqual(len(p.hub.events), 1, "once per driver")

    async def test_a_driver_already_in_hiring_is_not_posted_again_and_a_refusal_is_said(self):
        f, p = finisher([card(30, "DOE JOHN")])
        await self.finish(f, {"action": "silent", "messages": [], "actions": [], "reason": "", "hiring_post": dict(PLAN)})
        self.assertEqual(p.hub.events, [])
        f, p = finisher()
        out, _ = await self.finish(f, {"action": "silent", "messages": [], "actions": [], "reason": "fits",
                                       "hiring_post": {**PLAN, "years_of_experience": 1}})
        self.assertIn("HIRING post not prepared: the minimum we can hire is 2 yrs of exp", out["reason"])

    async def test_documents_for_a_posted_driver_are_offered_under_his_card(self):
        f, p = finisher([card(30, "DOE JOHN")])
        out, _ = await self.finish(f, {"action": "silent", "messages": [], "actions": [], "reason": "",
                                       "hiring_docs": {"driver": "John Doe", "message_ids": [7]}})
        self.assertEqual(out["actions"], [{"type": "add_docs", "to": str(HIRING), "card_id": 30, "from_chat": str(CHAT),
                                           "message_ids": [7], "driver": "DOE JOHN"}])
        self.assertIn(chat_finish.DOCS_HELD, out["held_by"], "always the owner's ✅ first")


class Sender:
    def __init__(self):
        self.calls = []

    async def album(self, to, from_chat, message_ids, caption_html=None, reply_to=None):
        self.calls.append((to, from_chat, message_ids, reply_to))
        return [900]


class OneHub:
    def __init__(self, item):
        self.item, self.results = item, []

    async def approved(self):
        items, self.item = ([self.item] if self.item else []), None
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append((outcome, error))


class ResolveReader:
    async def resolve(self, target):
        return int(target)

    async def history(self, chat_id, limit=20):
        return [msg(9, "docs")]


class AddDocsSendTest(unittest.IsolatedAsyncioTestCase):
    def item(self, from_chat=CHAT):
        action = {"type": "add_docs", "to": str(HIRING), "card_id": 30, "from_chat": str(from_chat), "message_ids": [7]}
        return {"id": "1", "source": "chat", "action": "silent", "chatId": str(CHAT), "messageIds": ["9"],
                "draft": {"messages": [], "actions": [action]}}

    async def test_posted_under_the_card_only_from_its_own_chat(self):
        sender, hub = Sender(), OneHub(self.item())
        await Outbox(ResolveReader(), sender, hub, log=lambda *_: None, allowed_ids=lambda: {HIRING}).run_once()
        self.assertEqual(sender.calls, [(HIRING, CHAT, [7], 30)])
        sender, hub = Sender(), OneHub(self.item(from_chat=777))
        await Outbox(ResolveReader(), sender, hub, log=lambda *_: None, allowed_ids=lambda: {HIRING}).run_once()
        self.assertEqual(sender.calls, [])
        self.assertEqual(hub.results[0][0], "failed")


if __name__ == "__main__":
    unittest.main()
