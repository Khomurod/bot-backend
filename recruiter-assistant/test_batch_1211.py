"""11 December 2026 batch: photos the model sees, HIRING and Safety linked to the chat, religion and
origin never count, Uzbek and bare yes/no, and the pre-send check. Made-up chats, people and drivers.
"""
import json
import unittest
from datetime import datetime, timedelta, timezone

import ambiguity
import chat_vision
import decisions
import guards
import hiring_context
import phones
import presend
import prefilter
import privacy
from chat_message import ChatMessage

NOW = datetime(2026, 12, 11, 15, 0, tzinfo=timezone.utc)


def m(i, text="", owner=False, media="", reply_to=None, date=NOW):
    return ChatMessage(id=i, chat_id=501, text=text, from_owner=owner, sender_id=None if owner else 601,
                       sender_name="" if owner else "Rec", media=media, reply_to=reply_to, date=date)


def card(i, name, link="https://t.me/rec_ali", date=NOW, phone=None):
    lines = ["Company driver - 80 CPM", "", name] + ([phone] if phone else []) + ["3 yrs of exp", "", "3rd party's referral"]
    return ChatMessage(id=i, chat_id=-100555, text="\n".join(lines), from_owner=True, links=(link,), date=date)


class ProtectedTest(unittest.TestCase):
    def test_religion_and_origin_never_hold_or_stop_a_pick_and_never_go_in_a_message(self):
        item = {"message_id": 5, "driver": "", "reason": "fits", "messages": ["Hello"], "confidence": 90,
                "red_flags": ["driver is NATIVE"], "outside_rules": ["Muslim", "NON DOMICILE"]}
        out = decisions.finalize_scan(json.dumps({"matches": [item]}), [5])[0]
        self.assertNotIn("stopped", out)
        self.assertEqual(out["held_by"], ["not in your rules: NON DOMICILE"], "a legal status still goes to the owner")
        self.assertIn("mentions religion, national origin or race", guards.problems(["is he muslim?"]))
        self.assertEqual(guards.problems(["white trailer is fine"]), [])


class LeaseTest(unittest.TestCase):
    def test_lease_only_for_team_drivers_and_owner_operators_and_finished_sap_are_kept(self):
        self.assertEqual(prefilter.reasons_to_drop("Solo lease driver, 6 yrs exp, OTR dry van"), [prefilter.SOLO_LEASE])
        for text in ("Team lease drivers, 35% of gross, 5 yrs exp", "Owner operator solo, 88% gross, 5 yrs",
                     "Company driver solo, SAP completed, 5 yrs 80 cpm"):
            self.assertEqual(prefilter.reasons_to_drop(text), [], text)


class AmbiguityTest(unittest.TestCase):
    def history(self, answer):
        return [m(1, "85ga yo deyaptimi?", owner=True), m(2, answer)]

    def test_a_bare_no_to_a_negative_question_is_never_acted_on(self):
        h = self.history("Не")
        out = ambiguity.check({"action": "reply", "messages": ["got you, no go"], "actions": [], "reason": "refused"}, h, h[1:])
        self.assertEqual(out["action"], "ask_owner")
        kept = ambiguity.check({"action": "reply", "messages": ["so he is ok with 85?"], "actions": []}, h, h[1:])
        self.assertEqual(kept["action"], "reply", "one clarifying question may go")

    def test_a_clear_answer_or_a_plain_question_is_left_alone(self):
        h = [m(1, "is he ok with 85?", owner=True), m(2, "no")]
        d = {"action": "reply", "messages": ["got you"], "actions": []}
        self.assertEqual(ambiguity.check(d, h, h[1:]), d)
        h2 = self.history("he is not ok with 85, wants 90")
        self.assertEqual(ambiguity.check(d, h2, h2[1:]), d)


class PrivacyTest(unittest.TestCase):
    def test_dates_of_birth_licence_numbers_and_addresses_leave_the_reason(self):
        text = privacy.scrub("CDL-A since 2021, DOB 03/14/1984, DL no. D1234567, 1234 Elm Street, 41 years old")
        for gone in ("03/14/1984", "D1234567", "1234 Elm Street"):
            self.assertNotIn(gone, text)
        self.assertIn("CDL-A since 2021", text)
        self.assertIn("41 years old", text)
        self.assertEqual(privacy.scrub("photo #1191541 and post #380173"), "photo #1191541 and post #380173",
                         "message references stay")


class SafetyAnswersTest(unittest.TestCase):
    def test_the_answer_under_a_card_or_under_the_owners_tag_is_found(self):
        history = [card(10, "DOE JOHN"), m(11, "please check his mvr @safety_x", owner=True, reply_to=10),
                   m(12, "#NotApproved", reply_to=11), card(20, "ROE JANE"), m(21, "does he have the old CDL?", reply_to=20),
                   card(30, "SMITH ANN"), m(31, "#Approved", reply_to=30)]
        answers = hiring_context.statuses(history, {10, 20, 30})
        self.assertEqual(answers[10], "Safety #NotApproved")
        self.assertEqual(answers[20], 'Safety asked: "does he have the old CDL?"')
        self.assertEqual(answers[30], "Safety #Approved")

    def test_a_phone_without_a_name_goes_to_the_one_fresh_card_not_declined(self):
        fresh, old, declined = card(40, "CROSE ANN"), card(41, "OLD ONE", date=NOW - timedelta(days=5)), card(42, "NO ONE")
        found = phones.pick_card([fresh, old], 601, "rec_ali", "", now=NOW)[0]
        self.assertEqual(found.id, 40)
        none = phones.pick_card([fresh, declined], 601, "rec_ali", "", {42: "Safety #NotApproved"}, now=NOW)[0]
        self.assertEqual(none.id, 40, "a declined card does not count")
        self.assertIsNone(phones.pick_card([fresh, card(43, "TWO TWO")], 601, "rec_ali", "", now=NOW)[0], "two: ask")


class Reader:
    async def attachment(self, chat_id, message_id, max_bytes):
        return (b"jpeg", "image/jpeg") if message_id != 3 else (None, None)


class VisionTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_recruiters_new_pictures_go_to_the_model_after_their_ids(self):
        new = [m(2, media="photo"), m(3, media="photo"), m(4, "hi"), m(5, media="document: back.png"), m(6, media="photo", owner=True)]
        blocks = await chat_vision.blocks(Reader(), 501, new)
        self.assertEqual([b.get("text") or b["type"] for b in blocks], ["#2", "image", "#5", "image"])
        self.assertEqual(chat_vision.with_pictures("chat", []), "chat")
        self.assertEqual(chat_vision.with_pictures("chat", blocks)[1:], blocks)


class Brain:
    def __init__(self, answer):
        self.answer, self.seen = answer, []

    async def review(self, model, system, user_text, schema):
        self.seen.append(user_text)
        return {"text": self.answer, "problem": None, "usage": {"input_tokens": 2000, "output_tokens": 80}}


class PreSendTest(unittest.IsolatedAsyncioTestCase):
    def checker(self, answer):
        self.spent = []
        brain = Brain(answer)
        return presend.PreSend(brain, lambda: {"rulesText": "rules"}, self.spent.append, lambda: True, log=lambda *_: None), brain

    async def test_a_clean_draft_stays_and_a_flagged_one_waits_for_the_owner(self):
        draft = {"action": "reply", "messages": ["ok bro"], "actions": [], "held_by": []}
        checker, brain = self.checker(json.dumps({"ok": True, "problems": []}))
        out, cost = await checker.check(draft, to="Dayana", chat_lines="#1 Dayana: hi")
        self.assertEqual(out, draft)
        self.assertGreater(cost, 0)
        self.assertIn("ok bro", brain.seen[0])
        checker, _ = self.checker(json.dumps({"ok": False, "problems": [{"kind": "bro_to_woman", "detail": "Dayana is a woman"}]}))
        out, _ = await checker.check(draft, to="Dayana", chat_lines="")
        self.assertEqual(out["held_by"], ["pre-send check: bro_to_woman: Dayana is a woman"])

    async def test_no_answer_holds_the_draft_and_nothing_to_send_is_not_checked(self):
        checker, _ = self.checker("not json")
        out, _ = await checker.check({"action": "reply", "messages": ["hi"], "actions": []}, to="x", chat_lines="")
        self.assertIn("pre-send check: other: the pre-send check could not run", out["held_by"])
        checker, brain = self.checker("{}")
        silent = {"action": "silent", "messages": [], "actions": []}
        self.assertEqual((await checker.check(silent, to="x", chat_lines=""))[0], silent)
        self.assertEqual(brain.seen, [])

    async def test_a_brain_without_review_skips_the_check(self):
        checker = presend.PreSend(object(), lambda: {}, lambda c: None, lambda: True)
        draft = {"action": "reply", "messages": ["hi"], "actions": []}
        self.assertEqual(await checker.check(draft, to="x", chat_lines=""), (draft, 0.0))


if __name__ == "__main__":
    unittest.main()
