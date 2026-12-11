"""11 December 2026: the owner's questions answered by reading only ("what did Leo send today?",
"who is waiting on Safety?", "today's report"). Made-up chats, people and drivers.
"""
import json
import unittest
from datetime import datetime, timedelta, timezone

import commands
import lookup
from chat_message import ChatMessage

NOW = datetime(2026, 12, 11, 18, 0, tzinfo=timezone.utc)
CHAT, HIRING, OTHER = 501, -100555, 777
CARD = "Company driver - 80 CPM\n\n{name}\n6 yrs of exp\n\n3rd party's referral"


def m(i, chat, text="", owner=False, minutes=0, reply_to=None, links=(), media=""):
    return ChatMessage(id=i, chat_id=chat, text=text, from_owner=owner, sender_id=None if owner else 601,
                       sender_name="" if owner else "Rec", sender_username="" if owner else "rec_ali",
                       date=NOW + timedelta(minutes=minutes), reply_to=reply_to, links=links, media=media)


HIRING_MSGS = [m(10, HIRING, CARD.format(name="DOE JOHN"), owner=True, minutes=-300, links=("https://t.me/rec_ali",)),
               m(11, HIRING, "#Approved", minutes=-200, reply_to=10),
               m(12, HIRING, CARD.format(name="ROE ANN"), owner=True, minutes=-100, links=("https://t.me/rec_ali",)),
               m(13, HIRING, CARD.format(name="POE BEN"), owner=True, minutes=-60 * 24 * 9)]
CHAT_MSGS = [m(20, CHAT, "", media="photo", minutes=-90),
             m(21, CHAT, "his DOB 01/02/1980, CDL no. D1234567, 12 Main Street", minutes=-89)]


class Reader:
    """Only reading calls exist here: anything that tried to write would fail."""

    async def chat_brief(self, chat_id):
        return {"id": chat_id, "title": {CHAT: "Rec", HIRING: "HIRING"}.get(chat_id, "x"), "username": "",
                "is_private": chat_id > 0}

    async def before(self, chat_id, before_id=0, limit=30):
        return list(CHAT_MSGS if chat_id == CHAT else HIRING_MSGS)

    async def search(self, chat_id, query, limit=30):
        return [x for x in HIRING_MSGS if x.from_owner] if chat_id == HIRING else []

    async def history(self, chat_id, limit=20):
        return list(HIRING_MSGS if chat_id == HIRING else CHAT_MSGS)


class Brain:
    def __init__(self, turns):
        self.turns, self.seen = list(turns), []

    async def plan_step(self, model, system, messages, tools):
        self.seen.append(messages[-1])
        return {"content": [{"type": "text", "text": "..."}], "calls": self.turns.pop(0), "problem": None,
                "usage": {"input_tokens": 1000, "output_tokens": 100}, "model": model}


class Hub:
    def __init__(self):
        self.records = []

    async def report(self):
        return {"day": "2026-12-11", "sentCount": 3, "waitingCount": 1,
                "waiting": [{"id": "9", "chat": "Rec", "words": "how many years?"}], "needsYou": [], "safetyRelays": []}

    async def record(self, event):
        self.records.append(event)
        return {"inserted": True}


def make(turns, read=(CHAT,)):
    spent = []
    look = lookup.Lookup(Reader(), Brain(turns), Hub(), lambda: {"timezone": "UTC"}, lambda: set(read), lambda: {HIRING},
                         charge=spent.append, budget_ok=lambda: True, clock=lambda: NOW)
    return look, spent


def last_result(look):
    return look.brain.seen[-1]["content"][0]["content"]


class LookupTest(unittest.IsolatedAsyncioTestCase):
    async def test_what_a_recruiter_sent_is_read_and_never_repeats_a_cdl_value(self):
        look, spent = make([[("1", "read_chat", {"chat_id": CHAT, "before_id": 0, "limit": 20})],
                            [("2", "answer", {"text": "Rec sent a photo and wrote: DOB 01/02/1980, CDL no. D1234567, "
                                                      "12 Main Street, SSN 123 45 6789."})]])
        text = await look.run("what did Rec send today?")
        self.assertIn("#21", last_result(look))
        for secret in ("01/02/1980", "D1234567", "12 Main Street", "123 45 6789"):
            self.assertNotIn(secret, text)
        self.assertGreater(sum(spent), 0)
        self.assertEqual(look.hub.records[0]["reason"], "Looked something up for the owner.")

    async def test_who_is_waiting_on_safety_lists_the_cards_without_an_answer(self):
        look, _ = make([[("1", "hiring_cards", {"days": 3})], [("2", "answer", {"text": "ROE ANN"})]])
        await look.run("who is waiting on Safety?")
        cards = last_result(look)
        self.assertIn("ROE ANN | referral: @rec_ali | no Safety answer yet", cards)
        self.assertIn("DOE JOHN | referral: @rec_ali | Safety #Approved", cards)
        self.assertNotIn("POE BEN", cards, "older than the days asked")

    async def test_todays_report_has_the_hubs_day_and_safetys_answers_in_hiring_today(self):
        look, _ = make([[("1", "today_report", {})], [("2", "answer", {"text": "3 sent, 1 waiting."})]])
        self.assertEqual(await look.run("today's report"), "3 sent, 1 waiting.")
        report = last_result(look)
        self.assertIn('"sentCount": 3', report)
        self.assertIn("#Approved: DOE JOHN", report)

    async def test_only_the_chats_it_reads_and_hiring(self):
        look, _ = make([[("1", "read_chat", {"chat_id": OTHER, "before_id": 0, "limit": 5}),
                         ("2", "read_chat", {"chat_id": HIRING, "before_id": 0, "limit": 5})],
                        [("3", "cannot_do", {"reason": "not found"})]])
        self.assertEqual(await look.run("what did someone else say?"), "not found")
        results = look.brain.seen[-1]["content"]
        self.assertTrue(results[0]["is_error"])
        self.assertIn("not one you may read", results[0]["content"])
        self.assertFalse(results[1]["is_error"], "HIRING is readable")

    def test_it_has_no_tool_that_writes(self):
        self.assertEqual({t["name"] for t in lookup.TOOLS},
                         {"list_chats", "read_chat", "search_chat", "hiring_cards", "today_report", "answer", "cannot_do"})


class CommandBrain:
    def __init__(self, answer):
        self.answer = answer

    async def command(self, model, system, user_text):
        return {"text": json.dumps(self.answer), "usage": {"input_tokens": 10, "output_tokens": 10}, "model": model}


class InboxHub:
    def __init__(self, text):
        self.text, self.answers, self.records = text, [], []

    async def inbox(self, wait):
        msgs, self.text = ([{"id": "1", "text": self.text}] if self.text else []), None
        return {"messages": msgs, "context": {"spentTodayUsd": 0}}

    async def answer(self, message_id, text, change, choices=None):
        self.answers.append((text, change))

    async def record(self, event):
        self.records.append(event)


class FakeLookup:
    def __init__(self):
        self.asked = []

    async def run(self, question, conversation=()):
        self.asked.append(question)
        return "Rec sent 2 photos."


class RoutingTest(unittest.IsolatedAsyncioTestCase):
    async def test_a_question_goes_to_the_look_up_and_changes_nothing(self):
        answer = {"reply": "unused", "change": {"kind": "change", "summary": "x", "settings": [], "rules_add": ["x"],
                                                "rules_replace": []},
                  "telegram_task": "", "question": "What did Rec send today?"}
        hub, look = InboxHub("what did rec send today?"), FakeLookup()
        await commands.Commander(CommandBrain(answer), hub, lambda: {"dailyBudgetUsd": 20}, lookup=look).run_once(0)
        self.assertEqual(look.asked, ["What did Rec send today?"])
        self.assertEqual(hub.answers, [("Rec sent 2 photos.", {"kind": "none"})])

    def test_several_rules_come_back_as_one_change(self):
        text = json.dumps({"reply": "Press ✅", "change": {"kind": "change", "summary": "3 rules", "settings": [],
                                                          "rules_add": ["a", "b"], "rules_replace": [{"old": "x", "new": "y"}]},
                           "telegram_task": "", "question": ""})
        reply, change, task, question, _act = commands.parse(text)
        self.assertEqual((change["rules_add"], change["rules_replace"], task, question), (["a", "b"], [{"old": "x", "new": "y"}], "", ""))


if __name__ == "__main__":
    unittest.main()
