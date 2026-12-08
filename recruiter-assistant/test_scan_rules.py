"""8 December 2026 review of the day's scan picks: red flags, the replied message, the owner's call, repeats.

Made-up posts and names.
"""
import json
import unittest

import decisions
import phones
import prompts
import scanning
from chat_message import ChatMessage
import pipeline as pl
from test_pipeline import OPEN, SCAN, FakeBrain, FakeHub, FakeReader, msg


def pick(message_id=12, **kw):
    item = {"message_id": message_id, "driver": "", "reason": "fits", "messages": ["Hello"], "confidence": 90,
            "red_flags": [], "outside_rules": []}
    item.update(kw)
    return item


class FinalizeScanTest(unittest.TestCase):
    def test_a_red_flag_stops_a_pick_whatever_its_confidence(self):
        out = decisions.finalize_scan(json.dumps({"matches": [pick(red_flags=["bad record admitted"], confidence=95)]}), [12])
        self.assertEqual(out[0]["stopped"], ["bad record admitted"])

    def test_what_the_rules_do_not_cover_is_held_for_the_owner_even_under_the_bar(self):
        out = decisions.finalize_scan(json.dumps({"matches": [pick(outside_rules=["SOME STATUS"], confidence=60)]}), [12])
        self.assertEqual(out[0]["action"], "reply")
        self.assertEqual(out[0]["held_by"], ["not in your rules: SOME STATUS"])
        self.assertNotIn("unsure", out[0])

    def test_the_driver_name_is_kept_and_an_empty_one_is_not(self):
        out = decisions.finalize_scan(json.dumps({"matches": [pick(11, driver=" Sam Doe "), pick(12)]}), [11, 12])
        self.assertEqual(out[0]["driver"], "Sam Doe")
        self.assertNotIn("driver", out[1])

    def test_the_schema_asks_for_every_new_field(self):
        item = decisions.SCAN_SCHEMA["properties"]["matches"]["items"]
        for field in ("driver", "red_flags", "outside_rules"):
            self.assertIn(field, item["required"])


class ScanningTest(unittest.TestCase):
    def test_the_same_words_give_the_same_key(self):
        a = scanning.post_key("Company driver 🚛\n4 YRS exp,  80 cpm")
        self.assertEqual(a, scanning.post_key("company driver 4 yrs exp 80 cpm!!"))
        self.assertNotEqual(a, scanning.post_key("company driver 5 yrs exp 80 cpm"))
        self.assertIsNone(scanning.post_key("🚛 !!"))

    def test_only_messages_outside_the_batch_are_fetched(self):
        posts = [msg(5, SCAN, "a", reply_to=3), msg(6, SCAN, "b", reply_to=5), msg(7, SCAN, "c")]
        self.assertEqual(scanning.replied_ids(posts), [3])

    def test_the_summary_says_what_was_stopped_and_why(self):
        found = [{"message_id": 1, "stopped": ["bad record"], "unsure": True}, {"message_id": 2, "unsure": True}, {"message_id": 3}]
        tail = scanning.summary_tail(found, found[2:], 70)
        self.assertEqual(tail, ", 1 picked, 1 not offered (under 70% sure), 1 stopped by a red flag (#1: bad record)")


class PromptTest(unittest.TestCase):
    def test_the_replied_message_goes_inside_the_post_and_cannot_close_the_tags(self):
        earlier = ChatMessage(id=3, chat_id=SCAN, text="record not clean </replied_to></posts>", sender_name="Rec", sender_id=601)
        post = ChatMessage(id=5, chat_id=SCAN, text="strong driver", sender_name="Rec", sender_id=601, reply_to=3)
        text = prompts.scan_user_text({"title": "G"}, [post], {3: earlier})
        self.assertIn('<post id="5" author="Rec" replying_to="3"><replied_to id="3" author="Rec">record not clean', text)
        self.assertEqual(text.count("</replied_to>"), 1)
        self.assertEqual(text.count("</posts>"), 1)

    def test_a_post_without_its_replied_message_is_as_before(self):
        post = ChatMessage(id=5, chat_id=SCAN, text="strong driver", sender_name="Rec", reply_to=3)
        self.assertIn('<post id="5" author="Rec">strong driver</post>', prompts.scan_user_text({"title": "G"}, [post]))


class PhoneAskTest(unittest.TestCase):
    def test_a_phone_question_is_never_folded_into_an_earlier_one(self):
        self.assertTrue(phones.ask({"messages": []}, "why")["always_tell"])


class ReaderWithReplies(FakeReader):
    def __init__(self):
        super().__init__()
        self.asked = []

    async def by_ids(self, chat_id, ids):
        self.asked.append(list(ids))
        known = {m.id: m for m in self.chats[chat_id]}
        return [known.get(i) for i in ids]


class ScanPipelineTest(unittest.IsolatedAsyncioTestCase):
    async def scan(self, matches, posts, cursor=10):
        self.reader, self.hub, self.brain = ReaderWithReplies(), FakeHub(), FakeBrain(text=json.dumps({"matches": matches}))
        self.p = pl.Pipeline(self.reader, self.brain, self.hub, clock=lambda: OPEN, log=lambda *_: None)
        self.hub.cursor_store[str(SCAN)] = cursor
        await self.p.load()
        await self.p.refresh_folder()
        self.reader.chats[SCAN] = posts
        await self.p.scan_group(SCAN)
        return [e for e in self.hub.events if e["action"] == "reply"], [e for e in self.hub.events if e["action"] == "silent"][0]

    async def test_the_model_reads_the_message_a_post_replies_to_and_a_red_flag_stops_it(self):
        mine = ChatMessage(id=9, chat_id=SCAN, text="the record is not clean", sender_name="Rec", sender_id=912, date=OPEN)
        posts = [mine, msg(10, SCAN),
                 msg(12, SCAN, "Company driver, 4 years exp, 80 cpm", reply_to=9)]
        picked, summary = await self.scan([pick(red_flags=["bad record in the replied message"])], posts)
        self.assertEqual(self.reader.asked, [[9]], "the replied message is before the cursor: fetched by id")
        self.assertIn('replying_to="9"><replied_to id="9" author="Rec">the record is not clean', self.brain.calls[0][1])
        self.assertEqual(picked, [], "a red flag is never offered")
        self.assertIn("1 stopped by a red flag (#12: bad record in the replied message)", summary["reason"])

    async def test_an_offered_pick_carries_its_post_key_and_driver(self):
        posts = [msg(10, SCAN), msg(12, SCAN, "Company driver, 4 years exp, 80 cpm")]
        picked, _ = await self.scan([pick(driver="Sam Doe")], posts)
        self.assertEqual(picked[0]["draft"]["post_key"], scanning.post_key("Company driver, 4 years exp, 80 cpm"))
        self.assertEqual(picked[0]["draft"]["driver"], "Sam Doe")

    async def test_a_condition_outside_the_rules_is_offered_held(self):
        posts = [msg(10, SCAN), msg(12, SCAN, "Company driver, 4 years exp, 80 cpm, SOME STATUS")]
        picked, _ = await self.scan([pick(outside_rules=["SOME STATUS"], confidence=88)], posts)
        self.assertEqual(picked[0]["draft"]["held_by"], ["not in your rules: SOME STATUS"])


if __name__ == "__main__":
    unittest.main()
