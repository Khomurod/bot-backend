"""11 December 2026: Safety's answer in HIRING, told to the recruiter who offered the driver.
Made-up chats, people and drivers; the shapes are those of real HIRING answers.
"""
import json
import unittest
from datetime import datetime, timedelta, timezone

import safety_relay
from chat_message import ChatMessage

NOW = datetime(2026, 12, 11, 15, 0, tzinfo=timezone.utc)
HIRING, CHAT = -100555, 501
CARD = "Company driver - 80 CPM\n\nDOE JOHN\n6 yrs of exp\n\n3rd party's referral"


def h(i, text="", owner=False, reply_to=None, user="safety_x", minutes=0, links=(), sender=700):
    return ChatMessage(id=i, chat_id=HIRING, text=text, from_owner=owner, sender_id=None if owner else sender,
                       sender_username="" if owner else user, reply_to=reply_to, date=NOW + timedelta(minutes=minutes),
                       links=links)


def c(i, text, owner=False, minutes=-60):
    return ChatMessage(id=i, chat_id=CHAT, text=text, from_owner=owner, sender_id=None if owner else 601,
                       sender_name="" if owner else "Rec", date=NOW + timedelta(minutes=minutes))


class Reader:
    def __init__(self, hiring, chat, bro=False, names=()):
        self.hiring, self.chat, self.bro, self.names = hiring, chat, bro, names

    async def history(self, chat_id, limit=20):
        return list(self.hiring if chat_id == HIRING else self.chat)

    async def by_ids(self, chat_id, ids):
        return [None for _ in ids]

    async def chat_brief(self, chat_id):
        return {"id": chat_id, "title": "Rec", "username": "rec_ali", "is_private": True}

    async def search(self, chat_id, query, limit=20):
        if query == "bro":
            return [c(1, "ok bro", owner=True)] if self.bro else []
        return [c(2, f"{query} JOHN, 6 yrs, cdl attached")] if query in self.names else []

    async def resolve(self, target):
        if target == "@rec_ali":
            return CHAT
        raise ValueError(target)


class Hub:
    def __init__(self, source=None):
        self.source, self.cursor = source, {}

    async def hiring_source(self, card_id):
        return self.source


class Presend:
    def __init__(self):
        self.seen = []

    async def check(self, decision, **kw):
        self.seen.append((decision, kw))
        return decision, 0.001


class Brain:
    def __init__(self, messages):
        self.messages, self.calls = messages, 0

    async def structured(self, model, system, user_text, schema, effort="low"):
        self.calls += 1
        return {"text": json.dumps({"messages": self.messages, "confidence": 88, "reason": "asks"}),
                "usage": {"input_tokens": 900, "output_tokens": 40}, "model": model}


class Pipe:
    def __init__(self, reader, hub, brain=None, cursor=10, watched=(CHAT,), safety=("700",)):
        self.reader, self.hub, self.brain = reader, hub, brain or Brain(["can you send his old cdl?"])
        self.settings = {"safetyUserIds": list(safety)} if safety is not None else {}
        self.cursors = {str(HIRING): cursor} if cursor else {}
        self.finisher = type("F", (), {"presend": Presend()})()
        self.records, self.spent, self.watched = [], [], set(watched)

    def hiring_ids(self):
        return {HIRING}

    def active(self):
        return True

    def read_ids(self):
        return set(self.watched)

    def watched_ids(self):
        return set(self.watched)

    def allowed_ids(self):
        return set(self.watched) | {HIRING}

    def budget_ok(self):
        return True

    def charge(self, cost):
        self.spent.append(cost)

    def _limits(self):
        return {"max_cpm": 85, "max_fee_usd": 0}

    def log(self, *_):
        pass

    async def _advance(self, chat_id, message_id):
        self.cursors[str(chat_id)] = max(int(self.cursors.get(str(chat_id), 0)), int(message_id))

    async def _record(self, source, chat_id, info, message_ids, outcome, decision=None, answer=None, cost=0.0, key=None):
        self.records.append({"source": source, "chat": chat_id, "ids": message_ids, "decision": decision, "key": key,
                             "cost": cost})


RECORDED = {"chatId": str(CHAT), "messageIds": ["7", "8"]}
CHAT_HISTORY = [c(7, "", minutes=-120), c(9, "any news on john?", minutes=-30)]


async def run(hiring, *, source=RECORDED, chat=CHAT_HISTORY, bro=False, names=(), brain=None, cursor=10, watched=(CHAT,),
              safety=("700",)):
    pipe = Pipe(Reader(hiring, chat, bro, names), Hub(source), brain, cursor, watched, safety)
    await safety_relay.SafetyRelay(pipe).run_once()
    return pipe


class SafetyRelayTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_first_read_only_marks_where_hiring_is(self):
        pipe = await run([h(10, CARD, owner=True), h(11, "#Approved", reply_to=10)], cursor=0)
        self.assertEqual(pipe.records, [])
        self.assertEqual(pipe.cursors[str(HIRING)], 11)

    async def test_approved_and_declined_are_fixed_words_to_the_chat_the_post_came_from(self):
        hiring = [h(10, CARD, owner=True), h(11, "please check his mvr and psp @safety_x", owner=True, reply_to=10),
                  h(12, "#Approved", reply_to=10, minutes=1)]
        pipe = await run(hiring)
        r = pipe.records[0]
        self.assertEqual((r["source"], r["chat"], r["key"]), ("chat", CHAT, f"safety:{HIRING}:12"))
        self.assertEqual(r["decision"]["messages"], ["gtg by safety"], "no bro: the owner never says it there")
        self.assertEqual((r["decision"]["relay"], r["decision"]["reply_to"], r["decision"]["confidence"]), ("approved", 7, 100))
        self.assertEqual(r["ids"], [9])
        hiring[2] = h(12, "#NotApproved two speeding tickets", reply_to=11, minutes=1)
        pipe = await run(hiring, bro=True)
        d = pipe.records[0]["decision"]
        self.assertEqual(d["messages"], ["sorry bro, declined by safety"])
        self.assertNotIn("speeding", json.dumps(pipe.records), "never Safety's reasons")
        self.assertEqual(len(pipe.finisher.presend.seen), 1, "the pre-send check reads it")

    async def test_a_question_is_written_by_the_model_and_a_drug_test_stays_the_owners(self):
        hiring = [h(10, CARD, owner=True), h(11, "please check @safety_x", owner=True, reply_to=10),
                  h(12, "need old cdl, and consent clh", reply_to=11, minutes=1)]
        pipe = await run(hiring)
        d = pipe.records[0]["decision"]
        self.assertEqual((d["action"], d["messages"], d["relay"], d["reply_type"]),
                         ("reply", ["can you send his old cdl?"], "question", "hiring"))
        self.assertGreater(pipe.records[0]["cost"], 0)
        hiring[2] = h(12, "when can he start? drug test is at 11:30", reply_to=10, minutes=1)
        pipe = await run(hiring)
        self.assertEqual(pipe.records[0]["decision"]["action"], "ask_owner")
        self.assertEqual(pipe.brain.calls, 0)

    async def test_what_is_not_safetys_answer_on_an_owners_card_is_left_alone(self):
        someone = "Company driver 85 CPM\nROE ANN\n2+ years of exp"
        hiring = [h(10, someone, user="other_x"), h(11, "CLH SENT", reply_to=10, minutes=1),
                  h(12, CARD, owner=True), h(13, "", reply_to=12, minutes=1),
                  h(14, "✅ APPROVED by Safety", reply_to=12, user="support_bot", minutes=1),
                  h(15, "team, status of the tests?", minutes=2)]
        pipe = await run(hiring)
        self.assertEqual(pipe.records, [])
        self.assertEqual(pipe.cursors[str(HIRING)], 15)

    async def test_only_the_safety_people_count_and_without_their_list_nothing_goes_by_itself(self):
        hiring = [h(10, CARD, owner=True), h(11, "is he in IL?", reply_to=10, user="dispatch_x", sender=800, minutes=1),
                  h(12, "#approved", reply_to=10, user="other_x", sender=801, minutes=1)]
        pipe = await run(hiring)
        self.assertEqual(pipe.records, [], "dispatch and another recruiter are not Safety")
        self.assertEqual(pipe.brain.calls, 0)
        approved = [h(10, CARD, owner=True), h(12, "#Approved", reply_to=10, minutes=1)]
        for safety in (None, ()):
            pipe = await run(approved, safety=safety)
            self.assertEqual(pipe.records[0]["decision"]["held_by"], [safety_relay.NO_SAFETY_LIST])

    async def test_never_when_the_owner_already_wrote_in_the_chat_after_safety(self):
        chat = CHAT_HISTORY + [c(10, "gtg bro", owner=True, minutes=5)]
        pipe = await run([h(10, CARD, owner=True), h(12, "#Approved", reply_to=10, minutes=1)], chat=chat)
        self.assertEqual(pipe.records, [])

    async def test_without_its_own_record_the_referral_profile_and_the_drivers_name_find_the_chat(self):
        card = h(10, CARD, owner=True, links=("https://t.me/rec_ali",))
        pipe = await run([card, h(12, "#Approved", reply_to=10, minutes=1)], source=None, names=("DOE",))
        d = pipe.records[0]["decision"]
        self.assertEqual((pipe.records[0]["chat"], d["held_by"], d["reply_to"]), (CHAT, [], 2))
        pipe = await run([card, h(12, "#Approved", reply_to=10, minutes=1)], source=None)
        self.assertEqual(pipe.records[0]["decision"]["held_by"], [safety_relay.NOT_SURE], "the name is not there: ✅ first")
        pipe = await run([card, h(12, "#Approved", reply_to=10, minutes=1)], source=None, watched=())
        r = pipe.records[0]
        self.assertEqual((r["chat"], r["decision"]["action"]), (HIRING, "ask_owner"), "no chat: the owner is told")


if __name__ == "__main__":
    unittest.main()
