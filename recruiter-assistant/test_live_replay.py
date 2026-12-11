"""The paid replay inside the worker (migration 0128): nothing recorded, nothing sent, the cap kept,
and a table without message text. Made-up chats and words.
"""
import unittest
from datetime import datetime, timezone

import live_replay
from chat_message import ChatMessage

NOW = datetime(2026, 12, 11, 15, 0, tzinfo=timezone.utc)
HIRING, CHAT = -100555, 501


def c(i, text, owner=False):
    return ChatMessage(id=i, chat_id=CHAT, text=text, from_owner=owner, sender_id=None if owner else 601, date=NOW)


class ChecksTest(unittest.TestCase):
    def test_each_expectation_is_checked_against_the_new_decision(self):
        decision = {"action": "reply", "messages": ["Got you, checking"], "confidence": 82, "reply_type": "checking",
                    "held_by": ["pre-send check: bro_to_woman: she is a woman"], "hiring_planned": True,
                    "actions": [{"type": "add_phone", "card_id": 30}]}
        held = live_replay.held_labels(decision["held_by"])
        self.assertEqual(held, ["pre-send: bro_to_woman"], "the flag's kind only, never its words")
        expect = {"action": "reply", "messages_lack": ["bro"], "messages_have": ["checking"], "held": True,
                  "held_by_has": "bro_to_woman", "hiring_post": True, "add_phone_to": [30], "no_add_phone_to": [31],
                  "confidence_at_least": 80, "reply_type": "price_question"}
        checks = live_replay.checks_for(expect, decision, held)
        self.assertEqual([k for k, ok in checks.items() if not ok], ["reply_type"])


class Hub:
    def __init__(self, job):
        self.job, self.done, self.recorded = job, [], []

    async def replay_job(self):
        job, self.job = self.job, None
        return {"job": job}

    async def replay_done(self, replay_id, results, cost_usd, error=None):
        self.done.append((replay_id, results, cost_usd, error))


class Reader:
    async def history_until(self, chat_id, message_id, limit=20):
        return [c(5, "driver solo 5 yrs"), c(6, "how much?", owner=True), c(7, "he wants 85")][: message_id - 4]

    async def chat_info(self, chat_id):
        return {"title": "Rec", "is_private": True}

    async def attachment(self, *a, **k):
        return None, None

    async def by_ids(self, chat_id, ids):
        return [None]


class Asker:
    async def chat(self, user_text, new_texts, finalize):
        return {"usage": {}}, {"action": "reply", "messages": ["got you, checking"], "confidence": 83,
                               "reply_type": "checking", "held_by": []}, 0.02, {}


class Finisher:
    def __init__(self):
        self.dry = []

    async def finish(self, decision, **kw):
        self.dry.append(kw.get("dry"))
        return {**decision, "hiring_planned": False}, 0.004


class Pipe:
    def __init__(self, job):
        self.hub, self.reader, self.asker, self.finisher = Hub(job), Reader(), Asker(), Finisher()
        self.settings = {}
        self.hiring_cards = type("H", (), {"text": staticmethod(lambda *a: _empty())})()

    def budget_ok(self):
        return True

    def hiring_ids(self):
        return {HIRING}

    def _examples(self, chat_id, history):
        return ""

    def _finalize_chat(self, answer, chat_id):
        return answer

    def log(self, *_):
        pass

    async def _record(self, *a, **k):
        raise AssertionError("a replay records nothing")


async def _empty():
    return ""


def job(items, cap=3.0):
    return {"id": "9", "capUsd": cap, "items": items, "notRun": [{"name": "old scan", "outcome": "not replayed"}]}


CHAT_ITEM = {"name": "checking case", "kind": "chat", "eventId": "300", "chatId": str(CHAT), "messageIds": ["7"],
             "old": {"confidence": 82, "status": "expired"}, "expect": {"reply_type": "checking", "messages_lack": ["85"]}}


class RunnerTest(unittest.IsolatedAsyncioTestCase):
    async def test_a_case_is_decided_dry_and_reported_with_the_cost(self):
        pipe = Pipe(job([CHAT_ITEM, {"name": "gone", "kind": "relay", "hiringMessageId": "3888", "expect": {}}]))
        self.assertEqual(await live_replay.ReplayRunner(pipe).run_once(), 3)
        replay_id, results, cost, error = pipe.hub.done[0]
        self.assertEqual((replay_id, error, round(cost, 3)), ("9", None, 0.024))
        self.assertEqual(pipe.finisher.dry, [True])
        row = results[1]
        self.assertEqual((row["outcome"], row["confidence"], row["checks"]), ("pass", 83, {"reply_type": True, "messages_lack": True}))
        self.assertEqual(results[0]["outcome"], "not replayed")
        self.assertEqual((results[2]["outcome"], results[2]["note"]), ("error", "the HIRING message is gone"))
        self.assertEqual(await live_replay.ReplayRunner(pipe).run_once(), 0, "once")

    async def test_it_stops_before_the_cap(self):
        pipe = Pipe(job([CHAT_ITEM] * 3, cap=0.18))
        await live_replay.ReplayRunner(pipe).run_once()
        outcomes = [r["outcome"] for r in pipe.hub.done[0][1][1:]]
        self.assertEqual(outcomes, ["pass", "pass", "skipped"], "a case starts only with $0.15 left under the cap")
        self.assertLess(pipe.hub.done[0][2], 0.18)


if __name__ == "__main__":
    unittest.main()
