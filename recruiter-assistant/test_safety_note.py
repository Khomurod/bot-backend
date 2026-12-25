"""25 December 2026: after a driver is posted to HIRING his recruiter is told "checking with safety".
Made-up chats, people and drivers.
"""
import unittest
from datetime import datetime, timedelta, timezone

import pipeline as pl
import safety_note
from chat_message import ChatMessage
from outbox import Outbox
from test_pipeline import DM, OPEN, FakeBrain, FakeHub, FakeReader, msg

NOW = datetime(2026, 12, 25, 16, 0, tzinfo=timezone.utc)
REC, GROUP, HIRING = 501, -100888, -100777


def m(i, text="", owner=False, chat=REC, minutes=5, media="", sender=REC, forwarded=False):
    return ChatMessage(id=i, chat_id=chat, text=text, from_owner=owner, media=media, forwarded=forwarded,
                       sender_id=None if owner else sender, date=NOW - timedelta(minutes=minutes))


def hiring(chat=REC, ids=(5, 6), tag="check him @safety_x"):
    return {"to": HIRING, "from_chat": chat, "groups": [list(ids)], "caption": "c", "captionText": "c", "tag": tag,
            "recruiter": {"id": str(REC), "name": "Ali"}}


class Reader:
    def __init__(self, chats, fail=False):
        self.chats, self.fail = chats, fail

    async def history(self, chat_id, limit=20):
        if self.fail:
            raise ConnectionError("down")
        return self.chats.get(chat_id, [])[-limit:]

    async def by_ids(self, chat_id, ids):
        known = {x.id: x for x in self.chats.get(chat_id, [])}
        return [known.get(i) for i in ids]


class Sender:
    def __init__(self, fail_tag=False, during=None):
        self.calls, self.fail_tag, self.during = [], fail_tag, during

    async def album(self, to, source, ids, caption):
        self.calls.append(("album", to))
        return [900]

    async def reply(self, chat_id, messages, reply_to=None):
        if chat_id == HIRING and self.fail_tag:
            raise TimeoutError
        if self.during and chat_id != HIRING:
            self.during()
        self.calls.append(("reply", chat_id, messages, reply_to))
        return [950 if chat_id == HIRING else 77]


class Hub:
    def __init__(self, item):
        self.items, self.results = [item], []

    async def approved(self):
        items, self.items = self.items, []
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append((outcome, error, sent))


DOCS = [m(5, media="photo"), m(6, media="photo")]


class TellTest(unittest.IsolatedAsyncioTestCase):
    async def post(self, chat, *, source=REC, watched=(REC, GROUP), sender=None, fail=False):
        self.sender = sender or Sender()
        self.hub = Hub({"id": "1", "action": "post_hiring", "chatId": str(source), "draft": {"hiring": hiring(source)}})
        self.outbox = Outbox(Reader({source: chat}, fail), self.sender, self.hub, log=lambda *_: None,
                             allowed_ids=lambda: {HIRING}, clock=lambda: NOW, notes=set(), watched_ids=lambda: set(watched))
        await self.outbox.run_once()
        return [c for c in self.sender.calls if c[0] == "reply" and c[1] != HIRING]

    async def test_the_recruiter_is_told_once_after_the_post_as_a_reply_to_the_documents(self):
        told = await self.post(DOCS)
        self.assertEqual(told, [("reply", REC, ["checking with safety"], 5)])
        self.assertEqual([c[1] for c in self.sender.calls], [HIRING, HIRING, REC], "the post and the tag come first")
        outcome, error, sent = self.hub.results[0]
        self.assertEqual((outcome, error), ("sent", None))
        self.assertIn({"chatId": str(REC), "messageId": "77"}, sent, "never learned from as the owner's words")

    async def test_not_when_the_owner_already_said_it_after_the_documents(self):
        for words in ("checking", "safety is checking", "ok, going to safety now", "i will check and let you know",
                      "Safety is still checkking"):
            with self.subTest(words):
                self.assertEqual(await self.post([*DOCS, m(7, words, owner=True, minutes=2)]), [])

    async def test_other_words_an_old_one_or_the_recruiters_own_do_not_count(self):
        for chat in ([m(4, "checking", owner=True), *DOCS],
                     [*DOCS, m(7, "can we check his med card please?", owner=True)],
                     [*DOCS, m(7, "sorry, declined by safety", owner=True)],
                     [*DOCS, m(7, "are you checking him?")],
                     [*DOCS, m(7, "still checking", owner=True, forwarded=True)],
                     [*DOCS, m(7, "checking", owner=True, minutes=90)]):
            self.assertEqual(len(await self.post(chat)), 1, chat[-1].text)

    async def test_in_a_group_only_when_the_recruiter_posted_the_documents_there(self):
        docs = [m(5, chat=GROUP, media="photo"), m(6, chat=GROUP, media="photo")]
        self.assertEqual(await self.post(docs, source=GROUP), [("reply", GROUP, ["checking with safety"], 5)])
        other = [m(5, chat=GROUP, media="photo", sender=999), m(6, chat=GROUP, media="photo", sender=999)]
        self.assertEqual(await self.post(other, source=GROUP), [])

    async def test_after_photos_the_owner_uploaded_himself_the_recruiter_is_told_without_a_reply(self):
        await self.post([], watched=())
        self.outbox.note.watched_ids = lambda: {REC}
        self.assertIsNone(await self.outbox._tell_recruiter({**hiring(), "groups": [], "upload": {"id": "u"}}, []))
        self.assertEqual(self.sender.calls[-1], ("reply", REC, ["checking with safety"], None))

    async def test_never_in_a_chat_it_does_not_talk_in_or_with_another_person(self):
        self.assertEqual(await self.post(DOCS, watched=()), [], "a group it only scans, or a chat out of the folder")
        self.assertEqual(await self.post(DOCS, source=502, watched=(502,)), [], "the documents came from someone else")

    async def test_the_post_stands_when_telling_fails_and_the_owner_is_told(self):
        self.assertEqual(await self.post(DOCS, fail=True), [])
        outcome, error, _ = self.hub.results[0]
        self.assertEqual(outcome, "sent")
        self.assertIn("was not told", error)

    async def test_nobody_is_told_when_the_tag_for_safety_is_missing(self):
        self.assertEqual(await self.post(DOCS, sender=Sender(fail_tag=True)), [])
        self.assertEqual(self.hub.results[0][0], "failed")

    async def test_the_note_is_recognised_even_before_the_send_returns(self):
        seen = []
        sender = Sender(during=lambda: seen.append(self.outbox.note.mine(REC, 77)))
        await self.post(DOCS, sender=sender)
        self.assertEqual(seen, [True])
        self.assertTrue(self.outbox.note.mine(REC, 77))
        self.assertFalse(self.outbox.note.mine(REC, 78), "the owner's next message is his own")


class AnswersNothingTest(unittest.IsolatedAsyncioTestCase):
    async def test_a_draft_waiting_in_that_chat_can_still_be_sent(self):
        note = m(8, safety_note.TEXT, owner=True, minutes=0)
        for notes, outcome in (({(REC, 8)}, "sent"), (set(), "stale")):
            hub = Hub({"id": "2", "source": "chat", "chatId": str(REC), "messageIds": ["6"],
                       "draft": {"messages": ["how much are you selling him for?"]}})
            await Outbox(Reader({REC: [*DOCS, note]}), Sender(), hub, log=lambda *_: None, notes=notes).run_once()
            self.assertEqual(hub.results[0][0], outcome)

    async def test_a_question_asked_just_before_the_note_is_still_answered(self):
        reader, hub, brain = FakeReader(), FakeHub(), FakeBrain()
        p = pl.Pipeline(reader, brain, hub, clock=lambda: OPEN, log=lambda *_: None)
        await p.load()
        await p.refresh_folder()
        hub.cursor_store[str(DM)] = 1
        await p.load()
        reader.chats[DM] = [msg(1, DM, "docs"), msg(2, DM, "what truck?"), msg(3, DM, safety_note.TEXT, owner=True)]
        p.notes.add((DM, 3))
        await p.handle_chat(DM, "chat")
        self.assertEqual(getattr(hub, "owner_answers", []), [], "the note is not the owner's answer")
        self.assertEqual([e["messageIds"] for e in hub.events], [["2"]])


if __name__ == "__main__":
    unittest.main()
