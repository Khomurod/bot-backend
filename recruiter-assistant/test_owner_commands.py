"""9 December 2026: the owner's commands it refused ("ask the rest", "post what we already have"),
the CDL it said it could not read, and the long answers. Made-up chats, people and drivers.
"""
import unittest

import hiring
import test_hiring_command as th
from outbox import Outbox
from tasks import TaskPlanner


class PhotoReader(th.FakeReader):
    async def photo(self, chat_id, message_id, max_bytes):
        found = {m.id: m for m in self.chats[chat_id]}.get(message_id)
        return b"\xff\xd8 full photo %d" % message_id if found is not None and found.media == "photo" else None


def planner(turns, settings=th.SETTINGS):
    brain, hub = th.ScriptedBrain(turns), th.RecordingHub()
    p = TaskPlanner(PhotoReader(), brain, hub, lambda: settings, lambda: {th.SRC}, charge=lambda c: None,
                    budget_ok=lambda: True, log=lambda *_: None)
    return p, brain, hub


class HiringWithWhatIsKnownTest(unittest.TestCase):
    def test_years_and_cpm_not_known_leave_their_lines_out(self):
        post = th.build(plan={**th.PLAN, "years_of_experience": 0, "cpm": 0})
        self.assertEqual(post["captionText"], "Company driver\n\nDOE JOHN\n\n3rd party's referral")
        self.assertEqual(th.build(plan={**th.PLAN, "cpm": 0})["captionText"],
                         "Company driver\n\nDOE JOHN\n3 yrs of exp\n\n3rd party's referral")

    def test_the_two_year_rule_stops_only_known_years(self):
        with self.assertRaises(hiring.Refused):
            th.build(plan={**th.PLAN, "years_of_experience": 1.5})

    def test_the_birth_year_checks_the_age_limit_and_goes_nowhere_else(self):
        settings = {**th.SETTINGS, "maxDriverAge": 60}
        ok = hiring.build({**th.PLAN, "birth_year": 1970}, messages=[th.msg(5), th.msg(6), th.msg(7, "document: mvr.pdf")],
                          person=th.PERSON, source={"id": th.SRC, "title": "Ali R"}, destination={"id": th.HIRING},
                          settings=settings, year=2026)
        self.assertNotIn("1970", repr(ok))
        with self.assertRaises(hiring.Refused) as caught:
            hiring.build({**th.PLAN, "birth_year": 1960}, messages=[th.msg(5), th.msg(6), th.msg(7)],
                         person=th.PERSON, source={"id": th.SRC}, destination={"id": th.HIRING}, settings=settings, year=2026)
        self.assertIn("over our age limit of 60", str(caught.exception))


class OwnerCommandTest(unittest.IsolatedAsyncioTestCase):
    async def test_ask_the_rest_becomes_a_message_that_waits_for_the_tick(self):
        p, _, hub = planner([[("t1", "propose_message", {"chat_id": th.SRC,
                                                         "messages": ["how many yrs of exp does he have bro?", "how much is he asking?"],
                                                         "summary": "ask the rest"})]])
        out = await p.run("do not ask for the name, ask the rest please")
        self.assertIn("press ✅", out["text"])
        event = hub.events[0]
        self.assertEqual((event["source"], event["action"], event["chatId"]), ("command", "reply", str(th.SRC)))
        self.assertEqual(event["draft"]["messages"], ["how many yrs of exp does he have bro?", "how much is he asking?"])
        self.assertIn("ask the rest", event["draft"]["command"])

    async def test_a_message_the_guards_hold_is_not_prepared(self):
        p, _, hub = planner([[("t1", "propose_message", {"chat_id": th.SRC, "messages": ["we pay $900 for him"], "summary": ""})]])
        out = await p.run("tell him the fee")
        self.assertIn("I did not prepare it", out["text"])
        self.assertEqual([e for e in hub.events if e.get("action") == "reply"], [])

    async def test_a_message_needs_no_hiring_chat_but_only_a_chat_it_may_read(self):
        p, _, hub = planner([[("t1", "propose_message", {"chat_id": 999, "messages": ["hi"], "summary": ""})]],
                            settings={**th.SETTINGS, "hiringChatId": None})
        out = await p.run("write to someone")
        self.assertIn("could not prepare the message", out["text"])

    async def test_it_looks_at_the_cdl_photo_and_never_at_a_file_as_one(self):
        p, brain, _ = planner([[("t1", "look_at_photos", {"chat_id": th.SRC, "message_ids": [5, 7]})],
                               [("t2", "cannot_do", {"reason": "done looking"})]])
        await p.run("post the driver")
        result = brain.seen[-1]["content"][0]["content"]
        self.assertEqual(result[0]["type"], "text")
        self.assertIn("Photos shown, in order: #5", result[0]["text"])
        self.assertIn("Not a photo or not readable: #7", result[0]["text"])
        self.assertEqual([b["type"] for b in result[1:]], ["image"])
        self.assertEqual(result[1]["source"]["media_type"], "image/jpeg")


class Sent:
    def __init__(self):
        self.calls = []

    async def reply(self, chat_id, messages, reply_to=None):
        self.calls.append((chat_id, messages))
        return [1]


class OneHub:
    def __init__(self, item):
        self.item, self.results = item, []

    async def approved(self):
        items, self.item = ([self.item] if self.item else []), None
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append((outcome, error))


class CommandSendTest(unittest.IsolatedAsyncioTestCase):
    def item(self, chat=th.SRC):
        return {"id": "1", "source": "command", "action": "reply", "chatId": str(chat), "messageIds": [],
                "draft": {"messages": ["how much is he asking?"], "command": "ask the rest"}}

    async def test_the_owners_message_goes_after_the_tick_whoever_wrote_last(self):
        sender, hub = Sent(), OneHub(self.item())
        await Outbox(None, sender, hub, log=lambda *_: None, allowed_ids=lambda: {th.SRC}).run_once()
        self.assertEqual(sender.calls, [(th.SRC, ["how much is he asking?"])])
        self.assertEqual(hub.results, [("sent", None)])

    async def test_never_to_a_chat_the_owner_did_not_allow(self):
        sender, hub = Sent(), OneHub(self.item(chat=777))
        await Outbox(None, sender, hub, log=lambda *_: None, allowed_ids=lambda: {th.SRC}).run_once()
        self.assertEqual(sender.calls, [])
        self.assertEqual(hub.results[0][0], "failed")


if __name__ == "__main__":
    unittest.main()
