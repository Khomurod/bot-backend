"""28 December 2026: what the assistant lost without a word. Each test is one way it happened. Made-up chats."""
import asyncio
import json
import unittest
from datetime import timedelta

import chat_vision
import pipeline as pl
import prompts
import recipients
import scanning
from bursts import Debouncer
from test_pipeline import DM, GROUP, OLD, OPEN, SCAN, FakeBrain, FakeHub, FakeReader, msg

HIRING = -100555
CONTACT = 424242
NO_PICKS = json.dumps({"matches": []})
CUT_OFF = "the model's answer was cut off"


def post(i, **kw):
    return msg(i, SCAN, f"Company driver {i} solo 5 years experience 70 cpm", **kw)


class Case(unittest.IsolatedAsyncioTestCase):
    async def make(self, brain=None, **settings):
        self.now, self.logs = OPEN, []
        self.reader, self.brain = FakeReader(), brain or FakeBrain()
        self.hub = FakeHub(**{"mode": "auto", "hiringChatId": str(HIRING), "scanIntervalMinutes": 240,
                              "contacts": [{"name": "Dispatch John", "chatId": str(CONTACT)}], **settings})
        self.reader.chats[DM] = [msg(1, DM, "old", date=OLD)]
        self.reader.chats[SCAN] = [post(1)]
        self.p = pl.Pipeline(self.reader, self.brain, self.hub, clock=lambda: self.now, log=self.logs.append)
        await self.p.load()
        await self.p.refresh_folder()
        await self.p.tick()

    async def later(self, **delta):
        self.now += timedelta(**delta)
        await self.p.tick()

    def decided(self, chat_id):
        return [e for e in self.hub.events if e["chatId"] == str(chat_id) and e["outcome"] == "decided"]

    def told(self):
        return [e for e in self.hub.events if e["outcome"] == "error"]


class GroupTest(Case):
    async def test_every_post_since_the_last_pass_is_read_however_many_came(self):
        await self.make(FakeBrain(NO_PICKS))
        self.reader.chats[SCAN] += [post(i) for i in range(2, 502)]
        await self.later(hours=4)
        prompt = self.brain.calls[-1][1]
        self.assertTrue(all(f"Company driver {i} " in prompt for i in (2, 100, 300, 501)))
        self.assertEqual(self.hub.cursor_store[str(SCAN)], 501)
        self.assertEqual(len(self.decided(SCAN)[-1]["messageIds"]), pl.MAX_IDS, "the hub refuses a longer list")

    async def test_an_offer_older_than_a_day_is_not_read(self):
        await self.make(FakeBrain(NO_PICKS))
        self.reader.chats[SCAN] += [post(2, date=OPEN - timedelta(hours=22)), post(3)]
        await self.later(hours=4)
        self.assertNotIn("Company driver 2 ", self.brain.calls[-1][1])
        self.assertIn("Company driver 3 ", self.brain.calls[-1][1])

    async def test_telegram_gives_the_newest_first_and_nothing_since_the_time_is_dropped(self):
        async def newest_first():
            for i in range(400, 0, -1):
                yield msg(i, SCAN, "x", date=OPEN - timedelta(minutes=400 - i))
        found = await scanning.oldest_first(newest_first(), OPEN - timedelta(minutes=300))
        self.assertEqual((found[0].id, found[-1].id, len(found)), (100, 400, 301))

    async def test_a_failed_pass_is_made_again_in_ten_minutes_not_in_four_hours(self):
        await self.make(FakeBrain(NO_PICKS))
        self.reader.chats[SCAN].append(post(2))
        real, self.reader.posts_after = self.reader.posts_after, self._down
        await self.later(hours=4)
        self.reader.posts_after = real
        await self.later(minutes=9)
        self.assertEqual(self.decided(SCAN), [])
        await self.later(minutes=1)
        self.assertEqual(self.decided(SCAN)[-1]["messageIds"], ["2"])

    async def test_an_answer_that_was_cut_off_does_not_drop_the_posts_and_then_the_owner_is_told(self):
        await self.make(FakeBrain("", problem=CUT_OFF))
        self.reader.chats[SCAN].append(post(2))
        await self.later(hours=4)
        await self.later(minutes=10)
        self.assertEqual((self.hub.cursor_store[str(SCAN)], self.told()), (1, []), "still to be judged")
        await self.later(minutes=10)
        self.assertEqual(self.hub.cursor_store[str(SCAN)], 2)
        self.assertIn("1 posts in chat -100888 were not judged", self.told()[0]["reason"])

    async def _down(self, *_args, **_kw):
        raise ConnectionError("down for a moment")


class PartnerGroupTest(Case):
    """A partner's group: drivers came without the owner's name on them and were skipped."""
    PROFILE = "DRIVER PROFILE Type: company solo Experience: 6 years Pay: 80 cpm"

    async def says(self, *messages, sender=None):
        """The model's prompts for these new messages, sent `sender` = {id: who}."""
        await self.make()
        self.hub.cursor_store[str(GROUP)] = self.p.cursors[str(GROUP)] = 1
        self.asked_for = []

        async def text(_settings, recruiter_id, _username):
            self.asked_for.append(recruiter_id)
            return "<hiring>cards</hiring>"
        self.p.hiring_cards.text = text
        self.reader.chats[GROUP] = [msg(1, GROUP, "old", owner=True)] + [
            type(m)(**{**m.__dict__, "sender_id": (sender or {}).get(m.id, m.sender_id)}) for m in messages]
        await self.p.handle_chat(GROUP, "chat")
        self.assertEqual(self.hub.cursor_store[str(GROUP)], messages[-1].id)
        return [text for kind, text in self.brain.calls if kind == "chat"]

    async def test_a_profile_or_papers_without_the_owners_name_are_answered(self):
        self.assertEqual(len(await self.says(msg(2, GROUP, self.PROFILE))), 1)
        self.assertEqual(len(await self.says(msg(2, GROUP, media="photo"), msg(3, GROUP, media="document: MVR.pdf"))), 1)

    async def test_what_the_same_recruiter_adds_later_is_answered_too_for_a_day(self):
        who = {2: 601, 3: 601}
        self.assertEqual(len(await self.says(msg(2, GROUP, self.PROFILE), msg(3, GROUP, "he wants 90"), sender=who)), 1)
        self.p.cursors[str(GROUP)] = 2
        await self.p.handle_chat(GROUP, "chat")
        self.assertEqual(len(self.brain.calls), 2)
        old = msg(2, GROUP, self.PROFILE, date=OPEN - timedelta(days=2))
        self.reader.chats[GROUP][1] = type(old)(**{**old.__dict__, "sender_id": 601})
        self.p.cursors[str(GROUP)] = 2
        await self.p.handle_chat(GROUP, "chat")
        self.assertEqual(len(self.brain.calls), 2, "an offer from two days ago does not make every word of theirs an offer")

    async def test_other_talk_a_request_and_a_bots_application_are_not(self):
        for m in (msg(2, GROUP, "team, who has a reefer?"), msg(2, GROUP, "need a driver with 2 years of experience asap"),
                  msg(2, GROUP, self.PROFILE, sender_username="Some_site_bot"), msg(2, GROUP, media="sticker")):
            self.assertEqual(await self.says(m), [])

    async def test_the_recruiter_is_the_one_who_offered_not_the_last_to_write(self):
        found = await self.says(msg(2, GROUP, self.PROFILE), msg(3, GROUP, "@owner ok", mentions_owner=True), sender={2: 601, 3: 602})
        self.assertEqual(self.asked_for, [601])
        self.assertIn("<hiring>cards</hiring>", found[0])


class ChatTest(Case):
    async def fail(self, target, name, times):
        real, left = getattr(target, name), {"n": times}

        async def flaky(*args, **kw):
            if left["n"]:
                left["n"] -= 1
                raise ConnectionError("down for a moment")
            return await real(*args, **kw)
        setattr(target, name, flaky)

    async def arrives(self, message):
        self.reader.chats[DM].append(message)
        debouncer = Debouncer(0, self.p.on_chat_quiet, log=self.logs.append)
        debouncer.poke(DM)
        await asyncio.sleep(0.02)

    async def test_a_moment_without_telegram_or_the_hub_leaves_nobody_unanswered(self):
        for target, name in (("reader", "history"), ("hub", "record")):
            await self.make()
            await self.fail(getattr(self, target), name, 1)
            await self.arrives(msg(2, DM, "driver available"))
            self.assertEqual(self.decided(DM), [], name)
            await self.later(minutes=1)
            self.assertEqual(self.decided(DM)[0]["messageIds"], ["2"], name)

    async def test_a_chat_that_keeps_failing_is_told_to_the_owner_once_a_day(self):
        await self.make()
        await self.fail(self.reader, "history", 10 ** 6)
        await self.arrives(msg(2, DM, "driver available"))
        for _ in range(pl.CHAT_TRIES - 2):
            await self.later(minutes=1)
        self.assertEqual(self.told(), [])
        for _ in range(180):
            await self.later(minutes=1)
        self.assertIn("I could not handle the last messages in chat 501", self.told()[0]["reason"])
        self.assertEqual(len({e["eventKey"] for e in self.told()}), 1, "the hub keeps one event per key")

    async def test_a_message_telegram_never_reported_is_found_within_the_hour(self):
        await self.make()
        self.reader.chats[DM].append(msg(2, DM, "driver available"))
        await self.later(minutes=30)
        self.assertEqual(self.decided(DM), [])
        await self.later(minutes=30)
        await self.later(minutes=1)
        self.assertEqual(self.decided(DM)[0]["messageIds"], ["2"])
        calls = len(self.brain.calls)
        await self.later(hours=1)
        await self.later(minutes=1)
        self.assertEqual(len([c for c in self.brain.calls[calls:] if c[0] == "chat"]), 0, "a handled chat costs nothing")


class ForwardTest(Case):
    def check(self, chat_id=DM, **action):
        full = {"type": "forward", "to": str(CONTACT), "from_chat": str(DM), "message_ids": [10], "messages": [], **action}
        return self.p.check_recipients({"action": "reply", "messages": ["ok"], "actions": [full], "reason": "", "confidence": 95}, chat_id)

    async def test_documents_never_go_from_hiring_or_another_chat_to_a_recruiter(self):
        await self.make()
        for source in (HIRING, SCAN, 502):
            self.assertEqual(self.check(from_chat=str(source), to=str(DM))["action"], "ask_owner", source)
        for source in (SCAN, 502, "HIRING"):
            self.assertEqual(self.check(from_chat=str(source))["action"], "ask_owner", source)

    async def test_a_standing_order_out_of_hiring_reaches_a_contact_only_after_the_owners_word(self):
        await self.make()
        for to in (str(CONTACT), "@dispatch_john"):
            out = self.check(from_chat=str(HIRING), to=to)
            self.assertEqual((out["action"], out["held_by"]), ("reply", [recipients.HIRING_HELD]), to)
        may = self.p.may_forward
        self.assertTrue(may(HIRING, CONTACT, DM) and may(DM, CONTACT, DM))
        self.assertFalse(may(HIRING, DM, DM) or may(DM, HIRING, DM) or may(502, CONTACT, DM) or may(DM, SCAN, DM))

    async def test_this_chats_documents_go_only_to_the_owners_contacts(self):
        await self.make()
        self.assertEqual(self.check()["action"], "reply")
        self.assertEqual(self.check(to="dispatch john")["action"], "reply")
        for to in (HIRING, SCAN):
            self.assertEqual(self.check(to=str(to))["action"], "ask_owner", to)

    async def test_words_for_hiring_wait_for_the_owner(self):
        await self.make()
        self.assertEqual(self.check(type="send", to=str(HIRING), messages=["hi"])["held_by"], [recipients.HIRING_HELD])
        self.assertEqual(self.check(type="send", messages=["hi"])["held_by"], [])

    def test_the_model_is_told_one_way_to_hiring(self):
        job = prompts.system_blocks({"rulesText": "rules"}, "chat")[0]["text"]
        self.assertNotIn("post_hiring", job)
        self.assertIn('A driver goes to HIRING only through "hiring_post"', job)


class PictureReader:
    async def attachment(self, chat_id, message_id, max_bytes):
        return b"jpeg", "image/jpeg"


class PicturesTest(unittest.IsolatedAsyncioTestCase):
    async def shown(self, history, new):
        return [b["text"] for b in await chat_vision.blocks(PictureReader(), DM, new, history) if b["type"] == "text"]

    async def test_the_photos_before_a_question_mark_are_seen(self):
        def by(i, sender, **kw):
            m = msg(i, DM, date=kw.pop("date", OPEN), **kw)
            return type(m)(**{**m.__dict__, "sender_id": sender})
        history = [by(1, 601, media="photo", date=OPEN - timedelta(days=2)), by(2, 601, media="photo"), by(3, 602, media="photo"),
                   msg(4, DM, owner=True, media="photo"), by(5, 601, media="photo"), by(6, 601, text="?")]
        self.assertEqual(await self.shown(history, history[-1:]), ["#2 (sent earlier)", "#5 (sent earlier)"],
                         "not an old one, another person's or the owner's")
        self.assertEqual(await self.shown(history, history[-2:]), ["#2 (sent earlier)", "#5"])


if __name__ == "__main__":
    unittest.main()
