"""The shadow pipeline with fake Telegram, fake model and fake hub. Made-up chats."""
import json
import unittest
from datetime import datetime, timedelta, timezone

import pipeline as pl
from chat_message import ChatMessage

OPEN = datetime(2026, 12, 8, 15, 0, tzinfo=timezone.utc)      # 09:00 in Chicago
CLOSED = datetime(2026, 12, 9, 4, 0, tzinfo=timezone.utc)     # 22:00 in Chicago
DM = 501
GROUP = -100777
SCAN = -100888
SCAN_FOLDER_GROUP = -100999
DAILY = {d: {"from": "06:00", "to": "21:00"} for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")}


OLD = OPEN - timedelta(hours=3)   # longer ago than the 2-hour catch-up (catchup.py)


def msg(i, chat, text="", owner=False, date=OPEN, **kw):
    return ChatMessage(id=i, chat_id=chat, text=text, from_owner=owner, sender_id=None if owner else 900 + i,
                       sender_name="" if owner else "Rec", date=date, **kw)


class FakeReader:
    def __init__(self):
        self.chats = {DM: [], GROUP: [], SCAN: [], SCAN_FOLDER_GROUP: [], 1234: []}
        self.private = {DM}

    async def folders(self):
        return {3: {"title": "3rd parties", "peers": {DM, GROUP}}, 4: {"title": "Driver offers", "peers": {SCAN_FOLDER_GROUP, 1234}}}

    def me_info(self):
        return {"id": 777, "name": "Owner", "username": None}

    async def chat_info(self, chat_id):
        return {"title": f"chat {chat_id}", "is_private": chat_id in self.private}

    async def newest_id(self, chat_id):
        return self.chats[chat_id][-1].id if self.chats[chat_id] else 0

    async def posts_after(self, chat_id, min_id, since):
        return [m for m in self.chats[chat_id] if m.id > min_id and (m.date is None or m.date >= since)]

    async def history(self, chat_id, limit=20):
        return self.chats[chat_id][-limit:]


class FakeBrain:
    def __init__(self, text=None, problem=None, usage=None):
        self.text = text or json.dumps({"action": "reply", "messages": ["still available?"], "reason": "ok", "confidence": 90})
        self.problem = problem
        self.usage = {"input_tokens": 1000, "output_tokens": 100} if usage is None else usage
        self.calls = []

    async def decide_chat(self, model, system, user_text):
        self.calls.append(("chat", user_text))
        return {"text": self.text, "problem": self.problem, "usage": self.usage, "model": model}

    async def pick_posts(self, model, system, user_text):
        self.calls.append(("scan", user_text))
        return {"text": self.text, "problem": self.problem, "usage": self.usage, "model": model}


class FakeHub:
    def __init__(self, **settings):
        self.s = {"mode": "shadow", "paused": False, "schedule": DAILY, "timezone": "America/Chicago",
                  "model": "claude-sonnet-5-5", "dailyBudgetUsd": 5, "watchFolderId": 3, "scanFolderId": 4, "watchChatIds": [],
                  "scanChatIds": [str(SCAN)], "rulesText": "rules", "maxCpm": 85, "minExperienceYears": 2,
                  "maxDriverAge": 60, "maxPercentPay": 30, "maxFeeUsd": 0, "spentTodayUsd": 0, "scanIntervalMinutes": 30, **settings}
        self.cursor_store = {}
        self.events = []
        self.reports = []

    async def telegram_info(self, info):
        self.reports.append(info)

    async def settings(self):
        return dict(self.s)

    async def cursors(self):
        return dict(self.cursor_store)

    async def advance_cursor(self, chat_id, message_id):
        self.cursor_store[str(chat_id)] = max(int(message_id), int(self.cursor_store.get(str(chat_id), 0)))

    async def owner_answered(self, chat_id, message_id):
        self.owner_answers = getattr(self, "owner_answers", []) + [(str(chat_id), int(message_id))]
        await self.advance_cursor(chat_id, message_id)

    async def record(self, event):
        self.events.append(event)
        return {"inserted": True}


class PipelineTest(unittest.IsolatedAsyncioTestCase):
    async def make(self, now=OPEN, brain=None, **settings):
        self.reader, self.hub, self.brain = FakeReader(), FakeHub(**settings), brain or FakeBrain()
        self.now = now
        self.p = pl.Pipeline(self.reader, self.brain, self.hub, clock=lambda: self.now, log=lambda *_: None)
        await self.p.load()
        await self.p.refresh_folder()

    async def test_first_sight_of_a_chat_never_answers_history(self):
        await self.make()
        self.reader.chats[DM] = [msg(1, DM, "old offer", date=OLD), msg(2, DM, "still there?", date=OLD)]
        await self.p.handle_chat(DM, "chat")
        self.assertEqual(self.hub.cursor_store[str(DM)], 2)
        self.assertEqual(self.brain.calls, [])
        self.assertEqual(self.hub.events, [])

    async def test_first_sight_answers_what_waited_for_the_owner_in_the_last_two_hours(self):
        await self.make()
        self.reader.chats[DM] = [msg(1, DM, "old", date=OLD), msg(2, DM, "ok", owner=True, date=OLD),
                                 msg(3, DM, "older one", date=OLD), msg(4, DM, "Hi, where are you located?")]
        await self.p.handle_chat(DM, "chat")
        self.assertEqual(self.hub.events[0]["messageIds"], ["4"], "only the recent message after the owner's last")
        self.assertEqual(self.hub.cursor_store[str(DM)], 4)

    async def test_a_chat_known_at_start_answers_its_very_first_new_message(self):
        reader = FakeReader()
        reader.chats[DM] = [msg(1, DM, "old offer", date=OLD)]
        self.reader, self.hub, self.brain, self.now = reader, FakeHub(), FakeBrain(), OPEN
        self.p = pl.Pipeline(reader, self.brain, self.hub, clock=lambda: self.now, log=lambda *_: None)
        await self.p.load()
        await self.p.refresh_folder()
        self.assertEqual(self.hub.cursor_store[str(DM)], 1)
        reader.chats[DM].append(msg(2, DM, "Hello, company driver available"))
        await self.p.handle_chat(DM, "chat")
        self.assertEqual(len(self.brain.calls), 1)
        self.assertEqual(self.hub.events[0]["messageIds"], ["2"])

    async def test_a_new_recruiter_message_is_decided_and_recorded_with_its_cost(self):
        await self.make()
        self.hub.cursor_store[str(DM)] = 2
        await self.p.load()
        self.reader.chats[DM] = [msg(1, DM, "x"), msg(2, DM, "y"), msg(3, DM, "Company driver available")]
        await self.p.handle_chat(DM, "chat")
        self.assertEqual(len(self.hub.events), 1)
        e = self.hub.events[0]
        self.assertEqual((e["outcome"], e["action"]), ("decided", "reply"))
        self.assertEqual(e["draft"]["messages"], ["still available?"])
        self.assertEqual(e["messageIds"], ["3"])
        self.assertGreater(e["costUsd"], 0)
        self.assertEqual(self.hub.cursor_store[str(DM)], 3)

    async def test_nothing_moves_outside_the_window_or_when_paused_or_off(self):
        for now, settings in ((CLOSED, {}), (OPEN, {"paused": True}), (OPEN, {"mode": "off"})):
            await self.make(now=now, **settings)
            self.hub.cursor_store[str(DM)] = 1
            await self.p.load()
            self.reader.chats[DM] = [msg(1, DM), msg(2, DM, "hello?")]
            await self.p.handle_chat(DM, "chat")
            self.assertEqual(self.hub.cursor_store[str(DM)], 1)
            self.assertEqual(self.brain.calls, [])

    async def test_the_owner_already_answered_so_nothing_is_asked(self):
        await self.make()
        self.hub.cursor_store[str(DM)] = 1
        await self.p.load()
        self.reader.chats[DM] = [msg(1, DM), msg(2, DM, "available"), msg(3, DM, "got you", owner=True)]
        await self.p.handle_chat(DM, "chat")
        self.assertEqual(self.brain.calls, [])
        self.assertEqual(self.hub.cursor_store[str(DM)], 3)

    async def test_a_group_message_not_for_the_owner_costs_nothing(self):
        await self.make()
        self.hub.cursor_store[str(GROUP)] = 1
        await self.p.load()
        self.reader.chats[GROUP] = [msg(1, GROUP), msg(2, GROUP, "team, who has a reefer?")]
        await self.p.handle_chat(GROUP, "chat")
        self.assertEqual(self.brain.calls, [])
        self.reader.chats[GROUP] += [msg(3, GROUP, "my driver", owner=True), msg(4, GROUP, "yes", reply_to=3)]
        await self.p.handle_chat(GROUP, "chat")
        self.assertEqual(len(self.brain.calls), 1)

    async def test_at_the_daily_limit_no_model_is_asked_and_the_cursor_stays(self):
        await self.make(spentTodayUsd=5)
        self.hub.cursor_store[str(DM)] = 1
        await self.p.load()
        self.reader.chats[DM] = [msg(1, DM), msg(2, DM, "available")]
        await self.p.handle_chat(DM, "chat")
        await self.p.handle_chat(DM, "chat")
        self.assertEqual(self.brain.calls, [])
        self.assertEqual(self.hub.cursor_store[str(DM)], 1)
        self.assertEqual({e["eventKey"] for e in self.hub.events}, {"budget:2026-12-08"})
        self.assertEqual(self.hub.events[0]["outcome"], "budget_reached")

    async def test_an_unreachable_model_is_retried_not_recorded(self):
        await self.make(brain=FakeBrain(problem="the model could not be reached (529)", usage={}))
        self.hub.cursor_store[str(DM)] = 1
        await self.p.load()
        self.reader.chats[DM] = [msg(1, DM), msg(2, DM, "available")]
        await self.p.handle_chat(DM, "chat")
        self.assertEqual(self.hub.events, [])
        self.assertEqual(self.hub.cursor_store[str(DM)], 1)
        self.assertIn(DM, self.p.retry_chats)

    async def test_a_scan_drops_by_rules_and_asks_the_model_about_the_rest(self):
        brain = FakeBrain(text=json.dumps({"matches": [{"message_id": 12, "reason": "fits", "messages": ["Hello"], "confidence": 90}]}))
        await self.make(brain=brain)
        self.hub.cursor_store[str(SCAN)] = 10
        await self.p.load()
        self.reader.chats[SCAN] = [msg(10, SCAN), msg(11, SCAN, "Lease to own wanted, 5 yrs exp"),
                                   msg(12, SCAN, "Company driver, 4 years exp, no SAP, 80 cpm")]
        await self.p.scan_group(SCAN)
        self.assertEqual(len(self.brain.calls), 1)
        self.assertNotIn("Lease to own", self.brain.calls[0][1])
        picked = [e for e in self.hub.events if e["action"] == "reply"]
        self.assertEqual(len(picked), 1)
        self.assertEqual(picked[0]["draft"]["message_id"], 12)
        self.assertEqual(picked[0]["draft"]["author_id"], "912")
        summary = [e for e in self.hub.events if e["action"] == "silent"][0]
        self.assertIn("lease-to-own: 1", summary["reason"])
        self.assertEqual(self.hub.cursor_store[str(SCAN)], 12)

    async def test_a_pick_under_70_percent_is_counted_not_offered(self):
        brain = FakeBrain(text=json.dumps({"matches": [{"message_id": 12, "reason": "maybe", "messages": ["Hello"], "confidence": 30}]}))
        await self.make(brain=brain)
        self.hub.cursor_store[str(SCAN)] = 10
        await self.p.load()
        self.reader.chats[SCAN] = [msg(10, SCAN), msg(12, SCAN, "Company driver, 80 cpm, OTR dry van")]
        await self.p.scan_group(SCAN)
        self.assertEqual([e for e in self.hub.events if e["action"] == "reply"], [])
        summary = [e for e in self.hub.events if e["action"] == "silent"][0]
        self.assertIn("0 picked, 1 not offered (under 70% sure)", summary["reason"])

    async def test_when_the_window_opens_every_chat_is_caught_up(self):
        await self.make(now=CLOSED)
        self.hub.cursor_store.update({str(DM): 1, str(SCAN): 1})
        await self.p.load()
        self.reader.chats[DM] = [msg(1, DM), msg(2, DM, "night message")]
        await self.p.tick()
        self.assertEqual(self.brain.calls, [])
        self.now = OPEN + timedelta(days=1)
        await self.p.tick()
        self.assertEqual(self.brain.calls[0][0], "chat")
        self.assertEqual(self.hub.events[0]["source"], "catch_up")


class FolderTest(unittest.IsolatedAsyncioTestCase):
    async def test_groups_in_the_scan_folder_are_scanned_and_people_there_are_not(self):
        hub = FakeHub()
        p = pl.Pipeline(FakeReader(), FakeBrain(), hub, clock=lambda: OPEN, log=lambda *_: None)
        await p.load()
        await p.refresh_folder()
        self.assertEqual(p.scan_ids(), sorted([SCAN, SCAN_FOLDER_GROUP]))
        self.assertNotIn(1234, p.scan_ids())
        self.assertEqual(p.watched_ids(), {DM, GROUP})
        report = hub.reports[0]
        self.assertEqual(report["me"]["id"], 777)
        self.assertEqual([(f["title"], f["groups"], f["people"]) for f in report["folders"]],
                         [("3rd parties", 1, 1), ("Driver offers", 1, 1)])

    async def test_a_refresh_request_rereads_the_folders(self):
        hub = FakeHub(refreshTelegram=True)
        p = pl.Pipeline(FakeReader(), FakeBrain(), hub, clock=lambda: CLOSED, log=lambda *_: None)
        await p.load()
        await p.tick()
        self.assertEqual(len(hub.reports), 1)


class RecipientsTest(unittest.IsolatedAsyncioTestCase):
    async def make(self):
        hub = FakeHub(contacts=[{"name": "Dispatch John", "chatId": "424242"}])
        p = pl.Pipeline(FakeReader(), FakeBrain(), hub, clock=lambda: OPEN, log=lambda *_: None)
        await p.load()
        await p.refresh_folder()
        return p

    async def test_a_contact_name_becomes_its_id_and_is_allowed(self):
        p = await self.make()
        d = p.check_recipients({"action": "silent", "messages": [], "actions": [
            {"type": "forward", "to": "dispatch john", "from_chat": str(GROUP), "message_ids": [5]}], "reason": ""}, GROUP)
        self.assertEqual(d["action"], "silent")
        self.assertEqual(d["actions"][0]["to"], "424242")

    async def test_a_chat_the_owner_did_not_allow_holds_the_decision(self):
        p = await self.make()
        d = p.check_recipients({"action": "reply", "messages": ["hi"], "actions": [
            {"type": "send", "to": "999999", "messages": ["x"]}], "reason": "r"}, DM)
        self.assertEqual(d["action"], "ask_owner")
        self.assertIn("not allowed", d["reason"])
        forward = p.check_recipients({"action": "silent", "messages": [], "actions": [
            {"type": "forward", "to": "424242", "from_chat": "-100123123", "message_ids": [1]}], "reason": ""}, DM)
        self.assertEqual(forward["action"], "ask_owner", "it may only forward from this chat")


if __name__ == "__main__":
    unittest.main()


class AutoModeTest(unittest.IsolatedAsyncioTestCase):
    async def test_auto_decides_like_ask_and_reports_how_sure_it_was(self):
        reader, hub, brain = FakeReader(), FakeHub(mode="auto"), FakeBrain()
        reader.chats[DM] = [msg(1, DM, "hi")]
        p = pl.Pipeline(reader, brain, hub, clock=lambda: OPEN, log=lambda *_: None)
        await p.load()
        await p.refresh_folder()
        reader.chats[DM].append(msg(2, DM, "solo driver, 5 years"))
        await p.handle_chat(DM, "chat")
        self.assertEqual(hub.events[-1]["draft"]["confidence"], 90)
        self.assertEqual(hub.events[-1]["mode"], "auto")
