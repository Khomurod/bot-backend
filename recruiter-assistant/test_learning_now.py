"""11 December 2026: the owner's answers learned at once, his corrections shown to the model, Uzbek
spelling in word matching, the weekly digest, the reply type, and a relay sent as a reply.
Made-up chats, people and drivers.
"""
import json
import unittest
from datetime import timedelta

import decisions
import examples
import weekly
from learner import Learner
from outbox import Outbox
from test_learning import DM, NOW, FakeHistoryReader, FakeLearnHub, m

CORRECTION = {"chatId": "77", "ownerMessageId": "5", "saidAt": "2026-12-10T10:00:00+00:00",
              "situation": "solo driver 5 yrs dry van how much you pay", "appDraft": "80 cpm",
              "ownerReply": "did he do SAP? dry van ok?"}


class CorrectionsHub(FakeLearnHub):
    async def examples(self):
        return {**await super().examples(), "corrections": [CORRECTION]}


class LearnAtOnceTest(unittest.IsolatedAsyncioTestCase):
    async def test_a_chat_the_owner_wrote_in_is_learned_at_the_next_short_pass(self):
        chat = [m(3, "driver solo dry van 7 years", minutes_ago=40), m(4, "send CDL", owner=True, minutes_ago=30),
                m(5, "here", minutes_ago=12), m(6, "thanks", owner=True, minutes_ago=5)]
        reader, hub = FakeHistoryReader({DM: chat}), FakeLearnHub(exclude=[])
        learner = Learner(reader, hub, clock=lambda: NOW, log=lambda *_: None)
        self.assertEqual(await learner.mine_recent(), 0, "nothing written: nothing read")
        learner.owner_wrote(DM)
        self.assertEqual(await learner.mine_recent(), 1, "the answer of 30 minutes ago; not the one of 5")
        self.assertEqual(reader.since[-1], NOW - timedelta(days=2))
        self.assertEqual(learner.pending, {DM}, "read again next time for the fresh answer")

    async def test_the_owners_corrections_come_first_in_the_prompt(self):
        learner = Learner(None, CorrectionsHub(stored=[]), clock=lambda: NOW, log=lambda *_: None)
        await learner.refresh()
        text = learner.similar_text(DM, [m(9, "solo driver 6 yrs dry van, how much you pay?")])
        self.assertIn("The owner corrected you here", text)
        self.assertIn("did he do SAP? dry van ok?", text)

    def test_uzbek_marks_do_not_split_a_word(self):
        self.assertEqual(examples.tokens("to'g'ri kelmadi"), examples.tokens("to‘g‘ri kelmadi"))
        self.assertIn("togri", examples.tokens("togri"))


class DigestHub:
    def __init__(self, due):
        self.due, self.done = due, []

    async def digest(self):
        return {"due": self.due, "weekStart": "2026-12-07", "corrections": [CORRECTION] * 3, "answers": []}

    async def digest_done(self, week_start, patterns):
        self.done.append((week_start, patterns))
        return {"made": True, "proposed": len(patterns)}


class DigestBrain:
    def __init__(self):
        self.calls = []

    async def structured(self, model, system, user_text, schema, effort="low"):
        self.calls.append(user_text)
        patterns = [{"pattern": "asks SAP and dry van before the price", "times": 3, "rule": "Ask SAP and dry van first."}]
        return {"text": json.dumps({"patterns": patterns}), "usage": {"input_tokens": 3000, "output_tokens": 90}}


class WeeklyDigestTest(unittest.IsolatedAsyncioTestCase):
    async def test_only_when_due_and_the_patterns_go_to_the_hub_for_a_proposal(self):
        brain, spent = DigestBrain(), []
        hub = DigestHub(due=False)
        digest = weekly.Digest(brain, hub, charge=spent.append, budget_ok=lambda: True, log=lambda *_: None)
        self.assertEqual(await digest.run_once(), 0)
        self.assertEqual(brain.calls, [])
        digest.hub = DigestHub(due=True)
        self.assertEqual(await digest.run_once(), 1)
        self.assertIn("did he do SAP?", brain.calls[0])
        self.assertEqual(digest.hub.done[0][0], "2026-12-07")
        self.assertGreater(spent[0], 0)


class ReplyTypeTest(unittest.TestCase):
    def test_the_models_reply_type_is_kept_and_an_unknown_one_dropped(self):
        answer = {"action": "reply", "messages": ["checking"], "actions": [], "reason": "r", "confidence": 82,
                  "reply_type": "checking"}
        self.assertEqual(decisions.finalize_chat(json.dumps(answer))["reply_type"], "checking")
        self.assertNotIn("reply_type", decisions.finalize_chat(json.dumps({**answer, "reply_type": "price"})))


class Sender:
    def __init__(self):
        self.calls = []

    async def reply(self, chat_id, messages, reply_to=None):
        self.calls.append((chat_id, messages, reply_to))
        return [900]


class OneHub:
    def __init__(self, item):
        self.item, self.results = item, []

    async def approved(self):
        items, self.item = ([self.item] if self.item else []), None
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append(outcome)


class ChatReader:
    def __init__(self, newest_owner):
        self.newest_owner = newest_owner

    async def history(self, chat_id, limit=20):
        return [m(9, "any news?"), m(10, "later", owner=True)] if self.newest_owner else [m(9, "any news?")]


class RelaySendTest(unittest.IsolatedAsyncioTestCase):
    ITEM = {"id": "1", "source": "chat", "action": "reply", "chatId": str(DM), "messageIds": ["9"],
            "draft": {"messages": ["gtg by safety"], "relay": "approved", "reply_to": 7}}

    async def test_a_relay_replies_to_the_drivers_message_unless_the_owner_wrote_since(self):
        sender, hub = Sender(), OneHub(dict(self.ITEM))
        await Outbox(ChatReader(False), sender, hub, log=lambda *_: None).run_once()
        self.assertEqual(sender.calls, [(DM, ["gtg by safety"], 7)])
        sender, hub = Sender(), OneHub(dict(self.ITEM))
        await Outbox(ChatReader(True), sender, hub, log=lambda *_: None).run_once()
        self.assertEqual((sender.calls, hub.results), ([], ["stale"]))


if __name__ == "__main__":
    unittest.main()
