"""9 December 2026: drafts kept waiting after the owner answered, three drafts for one burst, and
a "not posted to HIRING" that was wrong. Made-up chats, people and drivers.
"""
import unittest
from datetime import datetime, timezone

import hiring_context
import prompts
from chat_message import ChatMessage
from test_pipeline import DM, OPEN, FakeBrain, FakeHub, FakeReader, msg
import pipeline as pl

HIRING = -100555


def card(i, name, link, owner=True):
    text = f"Company driver - 80 CPM\n\n{name}\n3 yrs of exp\n\n3rd party's referral"
    return ChatMessage(id=i, chat_id=HIRING, text=text, from_owner=owner, links=(link,),
                       date=datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc))


class CardsReader:
    def __init__(self, posts=(), fail=False):
        self.posts, self.fail, self.searches = list(posts), fail, 0

    async def search(self, chat_id, query, limit=30):
        self.searches += 1
        if self.fail:
            raise ConnectionError("down")
        return self.posts


class HiringCardsTest(unittest.IsolatedAsyncioTestCase):
    async def test_this_recruiters_cards_are_listed_newest_first_and_others_are_not(self):
        reader = CardsReader([card(10, "DOE JOHN", "https://t.me/rec_ali"), card(12, "ROE JANE", "tg://user?id=42"),
                              card(11, "SMITH ANN", "https://t.me/someone_else"), card(13, "FAKE CARD", "tg://user?id=42", owner=False)])
        cards = hiring_context.HiringCards(reader, clock=lambda: 0)
        text = await cards.text({"hiringChatId": str(HIRING)}, 42, "rec_ali")
        self.assertIn("- ROE JANE (2026-12-08): no Safety answer yet\n- DOE JOHN (2026-12-08): no Safety answer yet", text)
        self.assertNotIn("SMITH ANN", text)
        self.assertNotIn("FAKE CARD", text, "only the owner's own cards")
        await cards.text({"hiringChatId": str(HIRING)}, 42, "rec_ali")
        self.assertEqual(reader.searches, 1, "one search serves every chat for a few minutes")

    async def test_no_hiring_chat_says_nothing_and_an_unreadable_one_says_so(self):
        self.assertEqual(await hiring_context.HiringCards(CardsReader()).text({}, 42, "rec_ali"), "")
        text = await hiring_context.HiringCards(CardsReader(fail=True)).text({"hiringChatId": str(HIRING)}, 42, "")
        self.assertIn("do not say a driver was or was not posted", text)
        none = await hiring_context.HiringCards(CardsReader([])).text({"hiringChatId": str(HIRING)}, 42, "")
        self.assertIn("No driver of this recruiter", none)

    def test_the_block_goes_before_the_chat(self):
        text = prompts.chat_user_text({"title": "Ali", "is_private": True}, [], "", "<hiring>x</hiring>\n")
        self.assertTrue(text.startswith("<hiring>x</hiring>\nChat: Ali"))


class OwnerAnsweredTest(unittest.IsolatedAsyncioTestCase):
    async def make(self):
        self.reader, self.hub = FakeReader(), FakeHub()
        self.p = pl.Pipeline(self.reader, FakeBrain(), self.hub, clock=lambda: OPEN, log=lambda *_: None)
        await self.p.load()
        await self.p.refresh_folder()

    async def test_the_owners_answer_is_reported_so_the_waiting_drafts_are_retired(self):
        await self.make()
        self.hub.cursor_store[str(DM)] = 1
        await self.p.load()
        self.reader.chats[DM] = [msg(1, DM, "old"), msg(2, DM, "driver ready?"), msg(3, DM, "yes send cdl", owner=True)]
        await self.p.handle_chat(DM, "chat")
        self.assertEqual(self.hub.owner_answers, [(str(DM), 3)])
        self.assertEqual(self.hub.cursor_store[str(DM)], 3)

    async def test_an_outgoing_message_reports_it_too_and_a_failure_is_only_logged(self):
        await self.make()
        await self.p.owner_wrote(DM, 9)
        self.assertEqual(self.hub.owner_answers, [(str(DM), 9)])

        async def broken(chat_id, message_id):
            raise ConnectionError("down")
        self.hub.owner_answered = broken
        await self.p.owner_wrote(DM, 10)


if __name__ == "__main__":
    unittest.main()
