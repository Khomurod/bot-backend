"""11 December 2026: where Safety's answer goes back when the app did not build the HIRING post itself.

Made-up people, chats and drivers; the shapes (times, albums, other cards) are those of the three
answers the replay could not place: a recruiter who offered his driver in a group, and a recruiter
who sends several drivers into her private chat.
"""
import unittest
from datetime import timedelta

import relay_source
import safety_relay
from chat_message import ChatMessage
from test_safety_relay import HIRING, NOW, Hub, Pipe, h

GROUP, OTHER_GROUP, PERSON, PRIVATE = -5001, -5002, 900, 901
POSTED = NOW  # the card
CARD = "Company driver - 80 CPM\n\nDOE JOHN\n20 yrs of exp\n\n3rd party's referral"
SECOND = "Company driver - 85 CPM\n\nROE ANN\n6 yrs of exp\n\n3rd party's referral"


def g(i, chat, minutes, text="", media="", album=0, sender=PERSON, owner=False):
    return ChatMessage(id=i, chat_id=chat, text=text, media=media, album=album, from_owner=owner,
                       sender_id=None if owner else sender, date=POSTED + timedelta(minutes=minutes))


def card(i, minutes, text=CARD, profile="rec_leo"):
    return ChatMessage(id=i, chat_id=HIRING, text=text, from_owner=True, date=POSTED + timedelta(minutes=minutes),
                       links=(f"https://t.me/{profile}",))


class Reader:
    """Telegram as the relay reads it: HIRING, the person's messages per chat, and @-names."""

    def __init__(self, hiring, by_chat, people=None, history=()):
        self.hiring, self.by_chat, self.history_ = hiring, by_chat, list(history)
        self.people = people if people is not None else {"@rec_leo": PERSON}
        self.asked = []

    async def history(self, chat_id, limit=20):
        return list(self.hiring) if chat_id == HIRING else list(self.history_)

    async def by_ids(self, chat_id, ids):
        return [None for _ in ids]

    async def chat_brief(self, chat_id):
        return {"id": chat_id, "title": "Group" if chat_id < 0 else "Rec", "username": "", "is_private": chat_id > 0}

    async def search(self, chat_id, query, limit=20):
        if chat_id == HIRING:
            return [m for m in self.hiring if m.from_owner]
        return []

    async def resolve(self, target):
        if target in self.people:
            return self.people[target]
        raise ValueError(target)

    async def messages_from(self, chat_id, user_id, before, limit=50):
        self.asked.append(chat_id)
        return [m for m in self.by_chat.get(chat_id, []) if m.sender_id == user_id and m.date <= before]


async def relay(hiring, by_chat, *, watched, people=None, history=()):
    pipe = Pipe(Reader(hiring, by_chat, people, history), Hub(None), watched=watched)
    await safety_relay.SafetyRelay(pipe).run_once()
    return pipe


# A recruiter's morning in a group: a sticker, a greeting, one album of the driver's papers, a few lines.
LEO_GROUP = [g(60, GROUP, -2, media="sticker"), g(61, GROUP, -2, "morning team"),
             g(62, GROUP, -1, media="photo", album=7), g(63, GROUP, -1, media="photo", album=7),
             g(64, GROUP, -1, "good driver"), g(65, GROUP, -1, "20 year exp"),
             g(66, GROUP, -1, "someone else's photo", media="photo", sender=950)]


class GroupTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_one_group_the_person_wrote_in_is_the_chat_and_one_album_makes_it_sure(self):
        hiring = [card(10, 0), h(12, "#Approved", reply_to=10, minutes=59)]
        pipe = await relay(hiring, {GROUP: LEO_GROUP, OTHER_GROUP: []}, watched=(GROUP, OTHER_GROUP, 501),
                           history=LEO_GROUP)
        r = pipe.records[0]
        self.assertEqual((r["chat"], r["decision"]["held_by"], r["decision"]["reply_to"]), (GROUP, [], 62),
                         "the group, sure, under the first photo of the album")
        self.assertEqual(r["decision"]["messages"], ["gtg by safety"])
        self.assertNotIn(HIRING, pipe.reader.asked, "HIRING is never searched as a recruiter group")
        self.assertNotIn(501, pipe.reader.asked, "only groups are searched")

    async def test_a_question_goes_to_the_group_too(self):
        hiring = [card(10, 0), h(12, "looks good. please ask consent clh", reply_to=10, minutes=11)]
        pipe = await relay(hiring, {GROUP: LEO_GROUP}, watched=(GROUP,), history=LEO_GROUP)
        d = pipe.records[0]["decision"]
        self.assertEqual((pipe.records[0]["chat"], d["relay"], d["action"], d["reply_to"]), (GROUP, "question", "reply", 62))

    async def test_no_group_or_two_groups_and_the_owner_is_told_why(self):
        hiring = [card(10, 0), h(12, "#Approved", reply_to=10, minutes=59)]
        for by_chat, where in (({GROUP: []}, "none of the watched groups"),
                               ({GROUP: LEO_GROUP, OTHER_GROUP: [g(70, OTHER_GROUP, -30, "hi")]}, "2 watched groups")):
            pipe = await relay(hiring, by_chat, watched=(GROUP, OTHER_GROUP))
            r = pipe.records[0]
            self.assertEqual((r["chat"], r["decision"]["action"]), (HIRING, "ask_owner"))
            self.assertIn(where, r["decision"]["reason"])

    async def test_words_older_than_two_days_do_not_count(self):
        old = [g(5, GROUP, -49 * 60, media="photo")]
        hiring = [card(10, 0), h(12, "#Approved", reply_to=10, minutes=59)]
        pipe = await relay(hiring, {GROUP: old}, watched=(GROUP,))
        self.assertEqual(pipe.records[0]["decision"]["action"], "ask_owner")

    async def test_a_profile_that_no_longer_exists_is_said(self):
        hiring = [card(10, 0, profile="gone_name"), h(12, "#Approved", reply_to=10, minutes=59)]
        pipe = await relay(hiring, {}, watched=(GROUP,))
        self.assertIn("@gone_name on the card is not a Telegram account now", pipe.records[0]["decision"]["reason"])


def private(i, minutes, text="", media="", album=0):
    return g(i, PRIVATE, minutes, text, media, album, sender=PRIVATE)


class PrivateChatTest(unittest.IsolatedAsyncioTestCase):
    people = {"@rec_day": PRIVATE}

    async def run_(self, chat, hiring):
        return await relay(hiring, {PRIVATE: chat}, watched=(PRIVATE,), people=self.people, history=chat)

    async def test_one_photo_and_no_other_card_is_sure(self):
        chat = [private(30, -42, "driver bor bitta"), private(31, -43, media="photo"), private(32, -41, "asap plz")]
        hiring = [card(10, 0, profile="rec_day"), h(12, "#Approved", reply_to=10, minutes=36)]
        r = (await self.run_(chat, hiring)).records[0]
        self.assertEqual((r["chat"], r["decision"]["held_by"], r["decision"]["reply_to"]), (PRIVATE, [], 31))

    async def test_a_second_driver_the_day_before_is_not_sure(self):
        # The day before: an album for another driver, who was posted too. Today: one photo.
        chat = [private(20, -29 * 60, media="photo", album=3), private(21, -29 * 60, media="photo", album=3),
                private(22, -29 * 60, "check him plz"), private(31, -43, media="photo"), private(32, -41, "asap plz")]
        hiring = [card(8, -29 * 60 + 5, text=SECOND, profile="rec_day"), card(10, 0, profile="rec_day"),
                  h(12, "need old cdl, and consent clh", reply_to=10, minutes=11)]
        d = (await self.run_(chat, hiring)).records[0]["decision"]
        self.assertEqual((d["held_by"], d.get("reply_to")), ([safety_relay.NOT_SURE], None))

    async def test_papers_after_the_last_card_and_new_ones_are_two_batches(self):
        # A missing paper for the driver before, then the new driver's photo: two batches, so not sure.
        chat = [private(40, -20 * 60, media="photo"), private(41, -16, media="photo"), private(42, -16, "6 years exp")]
        hiring = [card(10, 0, profile="rec_day"), h(12, "CLH sent, need accident report", reply_to=10, minutes=30)]
        d = (await self.run_(chat, hiring)).records[0]["decision"]
        self.assertEqual(d["held_by"], [safety_relay.NOT_SURE])

    async def test_one_album_for_two_drivers_is_not_sure_once_the_second_is_posted(self):
        chat = [private(50, -5, media="photo", album=9), private(51, -5, media="photo", album=9)]
        hiring = [card(10, 0, profile="rec_day"), card(11, 2, text=SECOND, profile="rec_day"),
                  h(12, "#Approved", reply_to=10, minutes=40)]
        d = (await self.run_(chat, hiring)).records[0]["decision"]
        self.assertEqual(d["held_by"], [safety_relay.NOT_SURE])


class BatchesTest(unittest.TestCase):
    def test_an_album_or_papers_minutes_apart_are_one_batch(self):
        msgs = [private(1, 0, media="photo", album=4), private(2, 0, media="photo", album=4),
                private(3, 1, "his cdl"), private(4, 8, media="document: med.pdf"), private(5, 30, media="photo"),
                private(6, 31, media="sticker")]
        self.assertEqual([[m.id for m in b] for b in relay_source.batches(msgs)], [[1, 2, 4], [5]])


if __name__ == "__main__":
    unittest.main()
