"""8 December 2026: a "dm" under another recruiter's driver post was opened as the offer.

A short reply is a comment and never reaches the model; another person's message is never read
as part of a post; experience that makes a driver older than the limit is dropped. Made-up posts.
"""
import json
import unittest

import pipeline as pl
import prefilter
import prompts
from chat_message import ChatMessage
from test_pipeline import OPEN, SCAN, FakeBrain, FakeHub, FakeReader


class CommentTest(unittest.TestCase):
    def test_a_short_reply_is_a_comment(self):
        for text in ("dm", "+", "interested", "pm me", "dm me for details", "", "🚛 🚛"):
            self.assertTrue(prefilter.is_comment(text), text)
        self.assertFalse(prefilter.is_comment("Company driver, 4 yrs, 80 cpm"))

    def test_experience_that_makes_the_driver_older_than_the_limit_is_dropped(self):
        drop = prefilter.reasons_to_drop
        self.assertIn("older than 60 (43 years of experience)", drop("Company driver, experience: 43 years, 70 cpm", max_age=60))
        self.assertEqual(drop("Company driver, 20 years exp, 80 cpm", max_age=60), [])
        self.assertEqual(drop("Company driver, age: 45, experience 30 years", max_age=60), [],
                         "a stated age wins over what the experience suggests")


class CdlHeldTest(unittest.TestCase):
    def test_a_cdl_held_under_the_minimum_drops_the_post_whatever_the_actual_experience(self):
        drop = prefilter.reasons_to_drop
        self.assertEqual(drop("Solo driver, 3 years exp actual / with CDL 5 months, 75 cpm, OTR"), ["CDL held less than 2 years"])
        self.assertEqual(drop("Company driver, 18 months with CDL, 80 cpm"), ["CDL held less than 2 years"])
        self.assertEqual(drop("Class A CDL, 3 yrs exp, 80 cpm OTR dry van"), [])
        self.assertEqual(drop("Company driver, CDL since 2023, 3 yrs exp"), [])
        self.assertEqual(drop("CDL holder 10+ years, 80 cpm OTR"), [])


class ReplyContextTest(unittest.TestCase):
    def test_another_persons_message_is_never_read_as_part_of_a_post(self):
        offer = ChatMessage(id=74, chat_id=SCAN, text="Company driver, 10 yrs, 70 cpm", sender_name="Rec A", sender_id=601)
        reply = ChatMessage(id=76, chat_id=SCAN, text="I have one too, 5 yrs, dm me", sender_name="Rec B", sender_id=602, reply_to=74)
        text = prompts.scan_user_text({"title": "G"}, [reply], {74: offer})
        self.assertIn('<post id="76" author="Rec B">I have one too', text)
        self.assertNotIn("replied_to", text)

    def test_the_job_says_the_opening_goes_to_the_posts_author_and_a_comment_is_no_pick(self):
        job = prompts.system_blocks({"rulesText": "rules"}, "scan")[0]["text"]
        self.assertIn("the opening messages go to the post's\n  author", job)
        self.assertIn('is never a pick', job)


class CommentScanTest(unittest.IsolatedAsyncioTestCase):
    async def test_a_dm_under_someone_elses_post_costs_nothing_and_opens_nothing(self):
        reader, hub = FakeReader(), FakeHub()
        brain = FakeBrain(text=json.dumps({"matches": [{"message_id": 76, "driver": "", "reason": "x", "messages": ["Hello"],
                                                        "confidence": 90, "red_flags": [], "outside_rules": []}]}))
        p = pl.Pipeline(reader, brain, hub, clock=lambda: OPEN, log=lambda *_: None)
        hub.cursor_store[str(SCAN)] = 75
        await p.load()
        await p.refresh_folder()
        reader.chats[SCAN] = [
            ChatMessage(id=74, chat_id=SCAN, text="Company driver, 43 yrs exp, 70 cpm", sender_id=601, sender_name="Rec A", date=OPEN),
            ChatMessage(id=76, chat_id=SCAN, text="dm", sender_id=602, sender_name="Rec B", date=OPEN, reply_to=74),
        ]
        await p.scan_group(SCAN)
        self.assertEqual(brain.calls, [])
        self.assertEqual([e for e in hub.events if e["action"] == "reply"], [])
        self.assertIn("a comment, not a driver post: 1", hub.events[0]["reason"])


if __name__ == "__main__":
    unittest.main()
