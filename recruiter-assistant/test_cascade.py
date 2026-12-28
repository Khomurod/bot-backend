"""Cheapest first (migration 0122): Haiku, then Sonnet, then Opus; guards on every tier; the trial only records.

Made-up chats and words.
"""
import json
import unittest

import cascade
import pipeline as pl
from asking import Asker
from chat_message import ChatMessage
from commands import Commander
from test_pipeline import DM, OPEN, SCAN, FakeHub, FakeReader, msg

H, S, O = cascade.HAIKU, cascade.SONNET, cascade.OPUS


def answer(action="reply", messages=("still available?",), confidence=90, actions=()):
    return json.dumps({"action": action, "messages": list(messages), "actions": list(actions),
                       "reason": "r", "confidence": confidence})


class ModelBrain:
    """A fake brain whose answer depends on the model asked."""

    def __init__(self, by_model, scan_by_model=None, unreachable=()):
        self.by_model = by_model
        self.scan_by_model = scan_by_model or {}
        self.unreachable = set(unreachable)
        self.calls = []

    async def _answer(self, kind, model, text):
        self.calls.append((kind, model))
        if model in self.unreachable:
            return {"text": "", "problem": "the model could not be reached (529)", "usage": {}, "model": model}
        return {"text": text, "problem": None, "usage": {"input_tokens": 1000, "output_tokens": 100}, "model": model}

    async def decide_chat(self, model, system, user_text):
        return await self._answer("chat", model, self.by_model.get(model, ""))

    async def pick_posts(self, model, system, user_text):
        return await self._answer("scan", model, self.scan_by_model.get(model, ""))

    async def command(self, model, system, user_text):
        self.calls.append(("command", model))
        return {"text": json.dumps({"reply": "ok", "change": {"kind": "none"}}), "problem": None,
                "usage": {"input_tokens": 10, "output_tokens": 5}, "model": model}


class RulesTest(unittest.TestCase):
    def test_which_models_and_in_what_order(self):
        self.assertEqual(cascade.chat_models(S, ["hi"]), [S])
        self.assertEqual(cascade.chat_models("cascade", ["solo driver, 5 yrs"]), [H, S, O])
        self.assertEqual(cascade.chat_models("cascade", ["he is $600"]), [S, O], "money talk skips Haiku")
        self.assertEqual(cascade.scan_models("cascade"), [H, S, O])
        self.assertEqual(cascade.concrete("cascade"), S)
        self.assertEqual(cascade.concrete(O), O)

    def test_what_stands_and_what_goes_up(self):
        reply = {"action": "reply", "messages": ["still available?"], "confidence": 90}
        self.assertTrue(cascade.chat_stands(reply, H, 85))
        self.assertFalse(cascade.chat_stands({**reply, "confidence": 80}, H, 85))
        self.assertFalse(cascade.chat_stands({"action": "ask_owner", "messages": [], "confidence": 99}, S, 85))
        for risky in (["$600 works bro"], ["sorry, our age max is 60"], ["gtg by safety bro"]):
            self.assertFalse(cascade.chat_stands({**reply, "messages": risky}, H, 85), risky)
            self.assertTrue(cascade.chat_stands({**reply, "messages": risky}, S, 85), risky)
        self.assertFalse(cascade.chat_stands({**reply, "held_by": ["it asks for your word"]}, S, 85), "not its own word")
        self.assertTrue(cascade.scan_stands([], 85), "nothing fits stands")
        self.assertFalse(cascade.scan_stands([{"action": "reply", "confidence": 70}], 85))


class AskerTest(unittest.IsolatedAsyncioTestCase):
    def asker(self, brain, **settings):
        self.spent = 0.0
        s = {"model": "cascade", "autoMinConfidence": 85, "rulesText": "r", **settings}

        def charge(cost):
            self.spent += cost

        return Asker(brain, lambda: s, charge, lambda: self.spent < s.get("budget", 99))

    @staticmethod
    def finalize(a):
        import decisions
        return decisions.finalize_chat(a.get("text"))

    async def test_haiku_sure_settles_at_one_tier(self):
        brain = ModelBrain({H: answer(confidence=92)})
        _, decision, cost, extra = await self.asker(brain).chat("u", ["solo driver?"], self.finalize)
        self.assertEqual(decision["action"], "reply")
        self.assertEqual([t["model"] for t in extra["tiers"]], [H])
        self.assertEqual(brain.calls, [("chat", H)])
        self.assertAlmostEqual(cost, self.spent)

    async def test_unsure_goes_up_and_every_tier_is_guarded(self):
        # Haiku names money above the cap (held by the guards), Sonnet is unsure, Opus is sure.
        brain = ModelBrain({H: answer(messages=["we can do $900"], confidence=99),
                            S: answer(confidence=80), O: answer(confidence=95)})
        _, decision, cost, extra = await self.asker(brain).chat("u", ["solo driver?"], self.finalize)
        self.assertEqual([t["model"] for t in extra["tiers"]], [H, S, O])
        self.assertEqual(extra["tiers"][0]["action"], "ask_owner", "Haiku's money draft was held")
        self.assertEqual(decision["confidence"], 95)
        self.assertGreater(cost, 0.001)

    async def test_nobody_sure_leaves_the_last_answer_for_the_owner(self):
        brain = ModelBrain({H: answer(confidence=72), S: answer(confidence=75), O: answer(confidence=78)})
        _, decision, _, extra = await self.asker(brain).chat("u", ["x"], self.finalize)
        self.assertEqual(len(extra["tiers"]), 3)
        self.assertEqual(decision["confidence"], 78, "the hub asks the owner with ✅ (below the bar)")

    async def test_the_daily_limit_stops_the_climb(self):
        brain = ModelBrain({H: answer(confidence=72), S: answer(confidence=95)})
        _, decision, _, extra = await self.asker(brain, budget=0.0001).chat("u", ["x"], self.finalize)
        self.assertEqual([t["model"] for t in extra["tiers"]], [H])
        self.assertEqual(decision["confidence"], 72)

    async def test_unreachable(self):
        brain = ModelBrain({H: answer()}, unreachable={H})
        _, decision, cost, _ = await self.asker(brain).chat("u", ["x"], self.finalize)
        self.assertIsNone(decision, "nothing paid: try again later")
        brain = ModelBrain({H: answer(confidence=72)}, unreachable={S})
        _, decision, _, extra = await self.asker(brain).chat("u", ["x"], self.finalize)
        self.assertEqual(decision["confidence"], 72, "a stronger model down: Haiku's unsure answer goes to the owner")

    async def test_the_trial_only_records_haiku_beside_the_chosen_model(self):
        brain = ModelBrain({S: answer(confidence=93), H: answer(confidence=90)})
        _, decision, cost, extra = await self.asker(brain, model=S, cascadeTrial=True).chat("u", ["x"], self.finalize)
        self.assertEqual(decision["confidence"], 93, "the chosen model decides")
        self.assertNotIn("tiers", extra)
        self.assertEqual(extra["trial"]["model"], H)
        self.assertTrue(extra["trial"]["stands"])
        self.assertTrue(extra["trial"]["agrees"])
        self.assertAlmostEqual(cost, self.spent, msg="the trial's cost counts toward the day")
        _, _, _, extra = await self.asker(brain, model=S).chat("u", ["x"], self.finalize)
        self.assertEqual(extra, {}, "no trial unless switched on")

    async def test_a_scan_climbs_only_when_a_pick_is_unsure(self):
        picks = lambda c: json.dumps({"matches": [{"message_id": 11, "reason": "fits", "messages": ["Hello"], "confidence": c}]})
        brain = ModelBrain({}, {H: picks(70), S: picks(90)})

        def finalize(a):
            import decisions
            return decisions.finalize_scan(a.get("text"), [11]), None

        _, (matches, problem), _, extra = await self.asker(brain).scan("u", finalize)
        self.assertEqual([t["model"] for t in extra["tiers"]], [H, S])
        self.assertEqual(matches[0]["confidence"], 90)
        brain = ModelBrain({}, {H: json.dumps({"matches": []})})
        _, (matches, _), _, extra = await self.asker(brain).scan("u", finalize)
        self.assertEqual((matches, len(extra["tiers"])), ([], 1))


class PipelineTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_event_carries_the_tiers_and_the_whole_cost(self):
        reader, hub = FakeReader(), FakeHub(model="cascade", autoMinConfidence=85, mode="auto")
        reader.chats[DM] = [msg(1, DM, "hi")]
        brain = ModelBrain({H: answer(confidence=70), S: answer(confidence=90)})
        p = pl.Pipeline(reader, brain, hub, clock=lambda: OPEN, log=lambda *_: None)
        await p.load()
        await p.refresh_folder()
        reader.chats[DM].append(ChatMessage(id=2, chat_id=DM, text="solo driver?", date=OPEN))
        await p.handle_chat(DM, "chat")
        event = hub.events[-1]
        self.assertEqual([t["model"] for t in event["draft"]["tiers"]], [H, S])
        self.assertEqual(event["model"], S)
        self.assertAlmostEqual(event["costUsd"], sum(t["costUsd"] for t in event["draft"]["tiers"]), places=5)

    async def test_the_owners_chat_never_runs_the_cascade(self):
        brain = ModelBrain({})

        class Hub:
            async def inbox(self, wait):
                return {"messages": [{"id": "1", "text": "status?"}], "context": {"spentTodayUsd": 0}}

            async def answer(self, *a):
                return {}

            async def record(self, e):
                return {}

        await Commander(brain, Hub(), lambda: {"model": "cascade", "dailyBudgetUsd": 20}).run_once(0)
        self.assertEqual(brain.calls, [("command", S)])

    async def test_scan_event_carries_tiers(self):
        reader, hub = FakeReader(), FakeHub(model="cascade")
        reader.chats[SCAN] = [msg(1, SCAN, "old")]
        brain = ModelBrain({}, {H: json.dumps({"matches": []})})
        p = pl.Pipeline(reader, brain, hub, clock=lambda: OPEN, log=lambda *_: None)
        await p.load()
        await p.refresh_folder()
        reader.chats[SCAN].append(msg(2, SCAN, "Company driver, 5 years, dry van, 70 cpm, age 40"))
        await p.scan_group(SCAN)
        self.assertEqual(hub.events[-1]["draft"]["tiers"][0]["model"], H)


if __name__ == "__main__":
    unittest.main()
