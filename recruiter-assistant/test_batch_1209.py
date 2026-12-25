"""9 December 2026 batch: requests for a driver, owner-operators and lease, "bro", recruiters the
owner already talks to, and the replay of cases. Made-up posts, names and ids.
"""
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import courtesy
import prefilter
import replay
from chat_message import ChatMessage


class PrefilterTest(unittest.TestCase):
    def test_a_request_for_a_driver_is_no_offer(self):
        for text in ("Sap completed clean driver kere 2year exp", "Haydovchi kerak, 2 yil tajriba, OTR",
                     "We are hiring CDL-A drivers, 2 yrs exp", "Need a company driver for dry van, OTR",
                     "kimda bor company driver 3 yil"):
            self.assertIn(prefilter.DEMAND_REASON, prefilter.reasons_to_drop(text), text)

    def test_an_offer_is_not_taken_for_a_request(self):
        for text in ("Driver: 5 yrs, OTR, dry van, ish kerak", "Looking for a company for my driver, 5 yrs exp, 80 cpm",
                     "Driver is looking for a company, 5 yrs, 80 cpm OTR", "Company driver, 4 yrs exp, needs home every 2 weeks, 80 cpm"):
            self.assertEqual(prefilter.reasons_to_drop(text), [], text)

    def test_owner_operators_and_lease_are_kept_and_only_lease_to_own_is_dropped(self):
        self.assertEqual(prefilter.reasons_to_drop("Owner operator, 88% gross, wants dedicated lanes, 5 yrs"), [])
        self.assertEqual(prefilter.reasons_to_drop("Team lease drivers, 35% of gross, 5 yrs exp"), [],
                         "a lease or O/O percentage is its share of gross, not a company driver's pay")
        self.assertEqual(prefilter.reasons_to_drop("Lease to own program wanted, 5 yrs, OTR"), ["lease-to-own"])
        self.assertEqual(prefilter.reasons_to_drop("Company driver 35% gross, 5 yrs exp OTR"), ["asks more than 30% of gross"])


class SpouseTest(unittest.TestCase):
    def test_a_passenger_is_a_no_unless_it_is_the_drivers_wife_or_husband(self):
        self.assertEqual(prefilter.reasons_to_drop("Company driver 5 yrs exp 80 cpm, wants a passenger"), ["wants a passenger"])
        for text in ("Company driver 5 yrs 80 cpm, passenger is his wife", "Company driver 5 yrs 80 cpm OTR, rider: husband",
                     "Haydovchi 5 yil, passenger xotini bilan, 80 cpm"):
            self.assertEqual(prefilter.reasons_to_drop(text), [], text)


class FakeReader:
    def __init__(self, found=(), fail=False):
        self.found, self.fail = list(found), fail

    async def search(self, chat_id, query, limit=30):
        if self.fail:
            raise ConnectionError("down")
        return self.found

    async def history(self, chat_id, limit=20):
        if self.fail:
            raise ConnectionError("down")
        return self.found[-limit:]


def said(text, owner=True):
    return SimpleNamespace(text=text, from_owner=owner)


class BroTest(unittest.IsolatedAsyncioTestCase):
    def test_bro_is_taken_out_and_the_rest_tidied(self):
        self.assertEqual(courtesy.without_bro("85 berse bomadimi bro?"), "85 berse bomadimi?")
        self.assertEqual(courtesy.without_bro("ok bro, checking"), "ok checking")
        self.assertEqual(courtesy.without_bro("bro"), "")
        self.assertEqual(courtesy.without_bro("brother is fine"), "brother is fine")

    async def test_only_where_the_owner_says_it(self):
        decision = {"action": "reply", "messages": ["thanks bro", "bro"]}
        self.assertEqual((await courtesy.mind_bro(decision, FakeReader([said("ok bro")]), 7))["messages"], ["thanks bro", "bro"])
        self.assertEqual((await courtesy.mind_bro(decision, FakeReader([said("ok bro", owner=False)]), 7))["messages"], ["thanks"])
        self.assertEqual((await courtesy.mind_bro(decision, FakeReader(fail=True), 7))["messages"], ["thanks"],
                         "not knowing means not saying it")

    async def test_a_known_recruiter_waits_only_when_unanswered_or_maybe_the_same_driver(self):
        # 25 December 2026: having a chat with the author is no reason to ask by itself.
        now = datetime(2026, 12, 25, 12, tzinfo=timezone.utc)
        words = "Company driver, 5 yrs exp, OTR dry van, 80 cpm, Atlanta GA, clean MVR, no SAP, ready"
        post = ChatMessage(id=6, chat_id=-100, text=words, sender_id=601)

        async def hold(*messages, **kw):
            chat = [ChatMessage(id=i, chat_id=601, text=t, from_owner=owner, date=now - timedelta(hours=h))
                    for i, (t, owner, h) in enumerate(messages, 1)]
            return await courtesy.opening_hold(FakeReader(chat, **kw), post, now)

        self.assertIsNone(await hold(("driver ready", False, 300), ("got you", True, 299)))
        self.assertIsNone(await hold(("ok", False, 30)), "their last word is over a day old")
        self.assertIsNone(await hold(("what trucks?", False, 2), ("the newest we have 2023 FRHT", True, 1)))
        self.assertEqual(await hold(("got you", True, 3), ("what is your MC?", False, 2)), courtesy.UNANSWERED)
        self.assertEqual(await hold((words.replace("Atlanta GA", "Atlanta"), False, 100), ("sorry", True, 99)),
                         courtesy.SAME_POST)
        self.assertIsNone(await hold((words, False, 200), ("sorry", True, 199)), "older than a week")
        self.assertIsNone(await hold(("Company driver", False, 100), ("ok", True, 99)), "too short to compare")
        self.assertIsNone(await hold())
        self.assertIsNone(await hold(fail=True), "an unreadable chat is treated as new")


def msg(i, text, owner=False, **kw):
    return {"id": i, "text": text, "owner": owner, "sender_id": 601, **kw}


CASES = [
    {"id": "prefilter kept", "kind": "prefilter", "text": "Company driver, 6 yrs exp, OTR dry van, 80 cpm", "expect": {"dropped": False}},
    {"id": "comment", "kind": "scan", "posts": [msg(5, "dm")], "model": {"matches": []},
     "expect": {"model_called": False, "offered": [], "summary_has": "a comment"}},
    {"id": "known recruiter not asked", "kind": "scan", "posts": [msg(6, "Company driver, 5 yrs exp, OTR dry van, 80 cpm")],
     "author_chats": {"601": [msg(1, "Hello", owner=True)]},
     "model": {"matches": [{"message_id": 6, "driver": "", "reason": "x", "messages": ["Hello"], "confidence": 90,
                            "red_flags": [], "outside_rules": []}]},
     "expect": {"offered": [6], "held": []}},
    {"id": "their question waits: held", "kind": "scan", "posts": [msg(6, "Company driver, 5 yrs exp, OTR dry van, 80 cpm")],
     "author_chats": {"601": [msg(1, "Hello", owner=True), msg(2, "what is your MC?")]},
     "model": {"matches": [{"message_id": 6, "driver": "", "reason": "x", "messages": ["Hello"], "confidence": 90,
                            "red_flags": [], "outside_rules": []}]},
     "expect": {"offered": [6], "held": [6]}},
    {"id": "bro", "kind": "chat", "history": [msg(1, "Hello", owner=True), msg(2, "driver ready")],
     "model": {"action": "reply", "messages": ["ok bro"], "actions": [], "reason": "x", "confidence": 90,
               "driver_phone": {"phone": "", "driver": ""}},
     "expect": {"action": "reply", "messages_lack": ["bro"]}},
    {"id": "opener twice", "kind": "opener", "post": msg(7, "Company driver, 5 yrs exp, OTR"),
     "author_chat": [msg(3, "Company driver, 5 yrs exp, OTR", owner=True, forwarded=True)],
     "expect": {"sent": False, "why_has": "already in your chat"}},
    {"id": "owner wrote after: not sent", "kind": "reply", "answers": [2],
     "history": [msg(2, "we need one ourselves"), msg(3, "aa tushundim, uzr", owner=True)], "expect": {"outcome": "stale"}},
    {"id": "still the recruiter's turn: sent", "kind": "reply", "answers": [2],
     "history": [msg(1, "Hello", owner=True), msg(2, "is the job still open?")], "expect": {"outcome": "sent"}},
    {"id": "model only", "kind": "chat", "model_only": True},
    {"id": "a wrong expectation fails", "kind": "prefilter", "text": "Lease to own, 5 yrs", "expect": {"dropped": False}},
]


class ReplayTest(unittest.TestCase):
    def test_each_kind_passes_a_model_only_case_is_listed_and_a_change_fails(self):
        results = {case_id: (verdict, problems) for case_id, verdict, problems in replay.replay(CASES)}
        for case_id in ("prefilter kept", "comment", "known recruiter not asked", "their question waits: held", "bro", "opener twice",
                        "owner wrote after: not sent", "still the recruiter's turn: sent"):
            self.assertEqual(results[case_id][0], "pass", (case_id, results[case_id][1]))
        self.assertEqual(results["model only"][0], "model only")
        self.assertEqual(results["a wrong expectation fails"][0], "fail")


if __name__ == "__main__":
    unittest.main()
