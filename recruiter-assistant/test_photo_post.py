"""11 December 2026: CDL and medical card photos the owner gives the assistant himself become a HIRING
post (preview, ✅, then the album from his account). Made-up drivers, people, chats and photos.
"""
import json
import unittest
from datetime import date, datetime, timezone

import commands
from chat_message import ChatMessage
from outbox import Outbox
from photo_post import PhotoPost
from sender import Sender

HIRING, APRIL, APRIL2, OTHER = -100555, 601, 602, 603
SETTINGS = {"mode": "ask", "hiringChatId": str(HIRING), "maxCpm": 85, "minExperienceYears": 2, "maxDriverAge": 60,
            "hiringTagText": "please check his mvr and psp @safety_x"}
READ = {"photos": [{"n": 1, "kind": "cdl_back"}, {"n": 2, "kind": "cdl_front"}, {"n": 3, "kind": "other"},
                   {"n": 4, "kind": "med_card"}],
        "last_name": "Doe", "first_name": "John", "birth_year": 1980, "cdl_class": "A",
        "cdl_a_original_issue": "2019-05-20", "restrictions": ["automatic only"], "med_card_expires": "2027-03",
        "recruiter": "April", "cpm": 0}
CHATS = {APRIL: {"id": APRIL, "title": "April | Hiring", "username": "april_hr", "is_private": True},
         APRIL2: {"id": APRIL2, "title": "Mark", "username": "mark_x", "is_private": True},
         OTHER: {"id": OTHER, "title": "Dispatch group", "username": "", "is_private": False},
         HIRING: {"id": HIRING, "title": "HIRING", "username": "", "is_private": False}}


class Brain:
    def __init__(self, reading):
        self.reading, self.calls = reading, []

    async def structured(self, model, system, user, schema, effort="low"):
        self.calls.append(user)
        return {"text": json.dumps(self.reading), "usage": {"input_tokens": 5000, "output_tokens": 200}, "model": model}


class Hub:
    def __init__(self, photos=4):
        self.photos, self.records, self.dropped, self.asking = photos, [], [], []

    async def upload_file(self, uid, n):
        return {"mime": "image/jpeg", "data": f"jpeg-{n}".encode()} if n < self.photos else None

    async def upload_asking(self, uid):
        self.asking.append(uid)

    async def upload_drop(self, uid):
        self.dropped.append(uid)

    async def record(self, event):
        self.records.append(event)
        return {"inserted": True, "notified": True}


class Reader:
    def __init__(self, cards=()):
        self.cards = list(cards)

    async def chat_brief(self, chat_id):
        return dict(CHATS[int(chat_id)])

    async def person(self, user_id):
        return {"id": user_id, "name": CHATS[user_id]["title"], "username": CHATS[user_id]["username"]}

    async def resolve(self, target):
        found = [c["id"] for c in CHATS.values() if c["username"] and "@" + c["username"] == target]
        if not found:
            raise ValueError(target)
        return found[0]

    async def search(self, chat_id, query, limit=30):
        return self.cards


def card(i, name):
    return ChatMessage(id=i, chat_id=HIRING, text=f"Company driver - 80 CPM\n\n{name}\n3 yrs of exp\n\n3rd party's referral",
                       from_owner=True, date=datetime(2026, 12, 10, tzinfo=timezone.utc))


def make(reading=READ, cards=(), photos=4, settings=SETTINGS, chats=(APRIL, APRIL2, OTHER)):
    hub, brain = Hub(photos), Brain(reading)
    post = PhotoPost(Reader(cards), brain, hub, lambda: dict(settings), lambda: set(chats), charge=lambda c: None,
                     budget_ok=lambda: True, today=lambda: date(2026, 12, 11))
    return post, hub, brain


def msg(text, uid="a" * 32, count=4, context=None):
    return {"id": "5", "text": text, "upload": {"id": uid, "count": count}, "context": context}


class PhotoPostTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_photos_become_one_preview_with_the_template_and_the_recruiters_current_link(self):
        post, hub, brain = make()
        text, choices = await post.run(msg("send to hiring, from April"))
        self.assertEqual((text, choices), ("The preview is in the Wenze bot: press ✅ there to post it to HIRING.", None))
        e = [r for r in hub.records if r["source"] == "command"][0]
        h = e["draft"]["hiring"]
        self.assertEqual(h["captionText"], "Company driver - 80 CPM\n\nDOE JOHN\n7 yrs of exp\n\n3rd party's referral")
        self.assertIn('href="https://t.me/april_hr"', h["caption"])
        self.assertEqual(h["upload"], {"id": "a" * 32, "order": [1, 0, 3], "kinds": ["CDL front", "CDL back", "med card"]})
        self.assertEqual((h["from_chat"], e["chatId"], h["tag"]), (APRIL, str(APRIL), SETTINGS["hiringTagText"]))
        self.assertIn("restrictions: automatic only", e["reason"])
        self.assertIn("Left out: photo 3", e["reason"])
        self.assertNotIn("1980", json.dumps(hub.records), "the birth year goes nowhere")
        self.assertNotIn("2019-05-20", json.dumps(hub.records), "nor the issue date")
        self.assertEqual(len(brain.calls[0]), 1 + 2 * 4, "the owner's words, then each photo after its number")
        self.assertEqual(hub.dropped, [], "kept until the post is done with (the hub drops it then)")

    async def test_the_rules_refuse_and_the_photos_are_dropped(self):
        for change, why in (({"cdl_class": "B"}, "class B: we hire CDL-A only"), ({"birth_year": 1960}, "over our age limit"),
                            ({"cdl_a_original_issue": "2025-06-01"}, "minimum we can hire is 2 yrs"),
                            ({"photos": [{"n": 1, "kind": "med_card"}]}, "could not see the front of the CDL")):
            post, hub, _ = make({**READ, **change})
            text, _c = await post.run(msg("send to hiring, from April"))
            self.assertIn(why, text)
            self.assertEqual((hub.dropped, [r for r in hub.records if r["source"] == "command"]), (["a" * 32], []))

    async def test_a_cpm_above_the_ceiling_or_unreadable_years_are_warnings_in_the_preview(self):
        post, hub, _ = make({**READ, "cpm": 95, "cdl_a_original_issue": "", "comment": "he is ready asap"})
        text, _c = await post.run(msg("send to hiring, from April, 95 cpm is fine"))
        self.assertIn("press ✅", text)
        h = [r for r in hub.records if r["source"] == "command"][0]["draft"]["hiring"]
        self.assertTrue(h["captionText"].startswith("Company driver - 95 CPM\n\nDOE JOHN\n? yrs of exp"))
        self.assertEqual(h["warnings"], ["the years of experience are not known: the post says ? yrs",
                                         "95 CPM is above your ceiling of 85"])
        self.assertEqual(h["tag"], "please check his mvr and psp @safety_x, he is ready asap")

    async def test_no_recruiter_named_asks_and_the_next_words_carry_on_with_the_same_photos(self):
        post, hub, brain = make({**READ, "recruiter": ""})
        text, choices = await post.run(msg("send to hiring"))
        self.assertTrue(text.startswith("Who is this driver from?"))
        self.assertEqual(hub.asking, ["a" * 32])
        text, _c = await post.run(msg("April"))
        self.assertIn("press ✅", text)
        self.assertEqual(len(brain.calls), 1, "the photos are read once")

    async def test_several_chats_fit_so_the_owner_chooses_and_an_unknown_name_is_asked_about(self):
        post, hub, _ = make({**READ, "recruiter": "hiring"}, chats=(APRIL, APRIL2))
        CHATS[APRIL2]["title"] = "Hiring Mark"
        try:
            text, choices = await post.run(msg("send to hiring, from hiring"))
        finally:
            CHATS[APRIL2]["title"] = "Mark"
        self.assertTrue(text.startswith("Several chats fit hiring"))
        self.assertEqual([c["value"] for c in choices], [f"from chat {APRIL}", f"from chat {APRIL2}"])
        text, _c = await post.run(msg("April | Hiring (@april_hr)", context=f"Your question: ...\nThe owner chose: x (from chat {APRIL})"))
        self.assertIn("press ✅", text)
        post, hub, _ = make({**READ, "recruiter": "Zed"})
        text, _c = await post.run(msg("send to hiring, from Zed"))
        self.assertIn("I could not find Zed among the chats I read", text)
        post, hub, _ = make({**READ, "recruiter": "Dispatch"})
        text, _c = await post.run(msg("send to hiring, from Dispatch"))
        self.assertIn("could not find Dispatch", text, "a group is never the referral")

    async def test_a_driver_already_in_hiring_is_not_posted_twice(self):
        post, hub, _ = make(cards=[card(30, "DOE JOHN")])
        text, _c = await post.run(msg("send to hiring, from April"))
        self.assertIn("DOE JOHN is already in HIRING (#30, 2026-12-10): nothing was posted.", text)
        self.assertEqual(hub.dropped, ["a" * 32])

    async def test_gone_photos_or_a_mode_that_does_not_send_post_nothing(self):
        post, hub, _ = make(photos=2)
        text, _c = await post.run(msg("send to hiring, from April"))
        self.assertIn("The photos are gone", text)
        post, hub, brain = make(settings={**SETTINGS, "mode": "shadow"})
        text, _c = await post.run(msg("send to hiring, from April"))
        self.assertIn("Ask me first or Auto", text)
        self.assertEqual((brain.calls, hub.dropped), ([], ["a" * 32]))


class Client:
    def __init__(self):
        self.files = []

    async def send_file(self, to, files, caption=None, parse_mode=None):
        self.files.append((to, [f.name for f in files], [f.getvalue() for f in files], caption))
        return [type("M", (), {"id": 900 + i})() for i in range(len(files))]

    async def get_input_entity(self, peer):
        return peer

    async def __call__(self, request):
        return None


class SenderTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_album_goes_from_memory_with_the_caption_on_the_first_photo(self):
        client = Client()
        ids = await Sender(client).album_files(HIRING, [(b"f", "image/jpeg"), (b"b", "image/png")], "<b>cap</b>")
        self.assertEqual(ids, [900, 901])
        self.assertEqual(client.files, [(HIRING, ["photo1.jpg", "photo2.png"], [b"f", b"b"], ["<b>cap</b>", ""])])


class AlbumSender:
    def __init__(self):
        self.calls = []

    async def album_files(self, to, files, caption):
        self.calls.append(("album", to, files, caption))
        return [900, 901]

    async def reply(self, to, messages, reply_to=None):
        self.calls.append(("reply", to, messages, reply_to))
        return [950]


class OneHub(Hub):
    def __init__(self, item, photos=4):
        super().__init__(photos)
        self.item, self.results = item, []

    async def approved(self):
        items, self.item = ([self.item] if self.item else []), None
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append((outcome, error, sent))


class OutboxTest(unittest.IsolatedAsyncioTestCase):
    def item(self):
        post = {"to": str(HIRING), "from_chat": str(APRIL), "groups": [], "caption": "<cap>", "captionText": "cap",
                "tag": "please check his mvr and psp @safety_x",
                "upload": {"id": "a" * 32, "order": [1, 0, 3], "kinds": ["CDL front", "CDL back", "med card"]}}
        return {"id": "1", "source": "command", "action": "post_hiring", "chatId": str(APRIL), "messageIds": [],
                "draft": {"hiring": post}}

    async def test_the_photos_are_posted_in_order_then_the_tag(self):
        sender, hub = AlbumSender(), OneHub(self.item())
        await Outbox(None, sender, hub, log=lambda *_: None, allowed_ids=lambda: {HIRING}).run_once()
        self.assertEqual(sender.calls, [
            ("album", HIRING, [(b"jpeg-1", "image/jpeg"), (b"jpeg-0", "image/jpeg"), (b"jpeg-3", "image/jpeg")], "<cap>"),
            ("reply", HIRING, ["please check his mvr and psp @safety_x"], 900)])
        self.assertEqual(hub.results[0][0], "sent")

    async def test_photos_gone_from_the_hub_post_nothing(self):
        sender, hub = AlbumSender(), OneHub(self.item(), photos=2)
        await Outbox(None, sender, hub, log=lambda *_: None, allowed_ids=lambda: {HIRING}).run_once()
        self.assertEqual((sender.calls, hub.results[0][0]), ([], "failed"))
        self.assertIn("send them again", hub.results[0][1])


class CommandBrain:
    async def command(self, model, system, user_text):
        raise AssertionError("photos never go to the chat model")


class InboxHub:
    def __init__(self):
        self.answers, self.sent = [], False

    async def inbox(self, wait):
        if self.sent:
            return {"messages": []}
        self.sent = True
        return {"messages": [msg("send to hiring, from April")], "context": {"spentTodayUsd": 0}}

    async def answer(self, message_id, text, change, choices=None):
        self.answers.append((text, change, choices))


class FakePhotos:
    def __init__(self):
        self.runs = []

    async def run(self, message, context=None):
        self.runs.append(message["upload"]["id"])
        return "The preview is in the Wenze bot: press ✅ there to post it to HIRING.", None


class RoutingTest(unittest.IsolatedAsyncioTestCase):
    async def test_a_message_with_photos_goes_to_the_photo_post(self):
        hub, photos = InboxHub(), FakePhotos()
        await commands.Commander(CommandBrain(), hub, lambda: {"dailyBudgetUsd": 20}, photos=photos).run_once(0)
        self.assertEqual(photos.runs, ["a" * 32])
        self.assertEqual(hub.answers[0][1], {"kind": "none"})


if __name__ == "__main__":
    unittest.main()
