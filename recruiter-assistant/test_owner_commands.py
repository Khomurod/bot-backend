"""9 December 2026: the owner's commands it refused ("ask the rest", "post what we already have"),
the CDL it said it could not read, and the HIRING template that must stay whole (a post without the
pay and years lines was "not our template"). Made-up chats, people and drivers.
"""
import unittest

import hiring
import test_hiring_command as th
from outbox import Outbox
from tasks import TaskPlanner


class PhotoReader(th.FakeReader):
    async def attachment(self, chat_id, message_id, max_bytes):
        found = {m.id: m for m in self.chats[chat_id]}.get(message_id)
        if found is None:
            return None, None
        if found.media == "photo":
            return b"jpeg %d" % message_id, "image/jpeg"
        if found.media.endswith(".pdf"):
            return b"pdf %d" % message_id, "application/pdf"
        return None, None


def planner(turns, settings=th.SETTINGS):
    brain, hub = th.ScriptedBrain(turns), th.RecordingHub()
    p = TaskPlanner(PhotoReader(), brain, hub, lambda: settings, lambda: {th.SRC}, charge=lambda c: None,
                    budget_ok=lambda: True, log=lambda *_: None)
    return p, brain, hub


class PayAndLinkTest(unittest.TestCase):
    def test_a_driver_paid_by_percent_gets_the_percent_in_the_pay_line(self):
        settings = {**th.SETTINGS, "maxPercentPay": 30}
        post = th.build(plan={**th.PLAN, "percent": 30, "cpm": 0}, settings=settings)
        self.assertTrue(post["captionText"].startswith("Company driver - 30%"))
        self.assertEqual(post["warnings"], [])
        # 11 December 2026: a limit is a warning in the preview, never a refusal; the owner's ✅ decides.
        above = th.build(plan={**th.PLAN, "percent": 35, "cpm": 0}, settings=settings)
        self.assertTrue(above["captionText"].startswith("Company driver - 35%"))
        self.assertEqual(above["warnings"], ["35% is above your limit of 30% of gross"])
        off = th.build(plan={**th.PLAN, "percent": 25, "cpm": 0}, settings={**th.SETTINGS, "maxPercentPay": 0})
        self.assertEqual(off["warnings"], ["percentage pay is not allowed on the settings page"])

    def test_a_link_whose_preview_shows_the_cdl_is_a_picture(self):
        post = th.build(plan={**th.PLAN, "message_ids": [5]}, messages=[th.msg(5, "link photo")])
        self.assertEqual(post["groups"], [[5]])


class TemplateTest(unittest.TestCase):
    def test_every_line_is_always_there_and_what_is_missing_is_said_in_the_preview(self):
        # 11 December 2026: missing years or pay never stop a HIRING post (the command wrote to the recruiter).
        unknown = th.build(plan={**th.PLAN, "years_of_experience": 0})
        self.assertIn("\n? yrs of exp\n", unknown["captionText"])
        self.assertEqual(unknown["warnings"], ["the years of experience are not known: the post says ? yrs"])
        unpaid = th.build(plan={**th.PLAN, "cpm": 0})
        self.assertTrue(unpaid["captionText"].startswith("Company driver - 80 CPM"))
        self.assertEqual(unpaid["warnings"], ["the pay was not given: the standard 80 CPM"])
        with self.assertRaises(hiring.Refused):
            th.build(plan={**th.PLAN, "years_of_experience": 1.5})

    def test_pictures_only_in_the_order_given_and_an_image_file_counts(self):
        messages = [th.msg(5, "document: back.JPG"), th.msg(6), th.msg(7, "document: mvr.pdf")]
        post = th.build(plan={**th.PLAN, "message_ids": [6, 5, 7]}, messages=messages)
        self.assertEqual(post["groups"], [[6, 5]], "CDL front, back; the PDF is left out")
        with self.assertRaises(hiring.Refused):
            th.build(plan={**th.PLAN, "message_ids": [7]}, messages=messages)

    def test_the_birth_year_checks_the_age_limit_and_goes_nowhere_else(self):
        settings = {**th.SETTINGS, "maxDriverAge": 60}
        ok = hiring.build({**th.PLAN, "birth_year": 1970}, messages=[th.msg(5), th.msg(6), th.msg(7, "document: mvr.pdf")],
                          person=th.PERSON, source={"id": th.SRC, "title": "Ali R"}, destination={"id": th.HIRING},
                          settings=settings, year=2026)
        self.assertNotIn("1970", repr(ok))
        with self.assertRaises(hiring.Refused) as caught:
            hiring.build({**th.PLAN, "birth_year": 1960}, messages=[th.msg(5), th.msg(6), th.msg(7)],
                         person=th.PERSON, source={"id": th.SRC}, destination={"id": th.HIRING}, settings=settings, year=2026)
        self.assertIn("over our age limit of 60", str(caught.exception))


class OwnerCommandTest(unittest.IsolatedAsyncioTestCase):
    async def test_ask_the_rest_becomes_a_message_that_waits_for_the_tick(self):
        p, _, hub = planner([[("t1", "propose_message", {"chat_id": th.SRC,
                                                         "messages": ["how many yrs of exp does he have bro?", "how much is he asking?"],
                                                         "summary": "ask the rest"})]])
        out = await p.run("do not ask for the name, ask the rest please")
        self.assertIn("press ✅", out["text"])
        event = hub.events[0]
        self.assertEqual((event["source"], event["action"], event["chatId"]), ("command", "reply", str(th.SRC)))
        self.assertEqual(event["draft"]["messages"], ["how many yrs of exp does he have bro?", "how much is he asking?"])
        self.assertIn("ask the rest", event["draft"]["command"])

    async def test_a_message_the_guards_hold_is_not_prepared(self):
        p, _, hub = planner([[("t1", "propose_message", {"chat_id": th.SRC, "messages": ["we pay $900 for him"], "summary": ""})]])
        out = await p.run("tell him the fee")
        self.assertIn("I did not prepare it", out["text"])
        self.assertEqual([e for e in hub.events if e.get("action") == "reply"], [])

    async def test_a_message_needs_no_hiring_chat_but_only_a_chat_it_may_read(self):
        p, _, hub = planner([[("t1", "propose_message", {"chat_id": 999, "messages": ["hi"], "summary": ""})]],
                            settings={**th.SETTINGS, "hiringChatId": None})
        out = await p.run("write to someone")
        self.assertIn("could not prepare the message", out["text"])

    async def test_it_reads_the_cdl_photo_and_the_mvr_pdf(self):
        p, brain, _ = planner([[("t1", "look_at_documents", {"chat_id": th.SRC, "message_ids": [5, 7, 4]})],
                               [("t2", "cannot_do", {"reason": "done looking"})]])
        await p.run("post the driver")
        result = brain.seen[-1]["content"][0]["content"]
        self.assertEqual(result[0]["type"], "text")
        self.assertIn("Shown, in order: #5, #7", result[0]["text"])
        self.assertIn("not readable: #4", result[0]["text"])
        self.assertEqual([(b["type"], b["source"]["media_type"]) for b in result[1:]],
                         [("image", "image/jpeg"), ("document", "application/pdf")])


class Sent:
    def __init__(self):
        self.calls = []

    async def reply(self, chat_id, messages, reply_to=None):
        self.calls.append((chat_id, messages))
        return [1]


class OneHub:
    def __init__(self, item):
        self.item, self.results = item, []

    async def approved(self):
        items, self.item = ([self.item] if self.item else []), None
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append((outcome, error))


class CommandSendTest(unittest.IsolatedAsyncioTestCase):
    def item(self, chat=th.SRC):
        return {"id": "1", "source": "command", "action": "reply", "chatId": str(chat), "messageIds": [],
                "draft": {"messages": ["how much is he asking?"], "command": "ask the rest"}}

    async def test_the_owners_message_goes_after_the_tick_whoever_wrote_last(self):
        sender, hub = Sent(), OneHub(self.item())
        await Outbox(None, sender, hub, log=lambda *_: None, allowed_ids=lambda: {th.SRC}).run_once()
        self.assertEqual(sender.calls, [(th.SRC, ["how much is he asking?"])])
        self.assertEqual(hub.results, [("sent", None)])

    async def test_never_to_a_chat_the_owner_did_not_allow(self):
        sender, hub = Sent(), OneHub(self.item(chat=777))
        await Outbox(None, sender, hub, log=lambda *_: None, allowed_ids=lambda: {th.SRC}).run_once()
        self.assertEqual(sender.calls, [])
        self.assertEqual(hub.results[0][0], "failed")


class ImageFileClient:
    """A CDL photo sent as a photo (#5) and one sent as a file (#6)."""

    def __init__(self):
        self.sent = None

    async def get_messages(self, chat, ids=None):
        from types import SimpleNamespace as NS
        return [NS(id=5, media="media-5", photo=True, document=None),
                NS(id=6, media="media-6", photo=None, document=True, file=NS(name="back.png"))]

    async def download_media(self, message, file=None):
        return b"png bytes"

    async def send_file(self, to, files, caption=None, parse_mode=None):
        self.sent = files
        return [type("M", (), {"id": 900 + n})() for n, _ in enumerate(files)]

    async def get_input_entity(self, peer):
        return peer

    async def __call__(self, request):
        return None


class PreviewClient(ImageFileClient):
    async def get_messages(self, chat, ids=None):
        from types import SimpleNamespace as NS
        return [NS(id=7, media="webpage-7", photo=None, document=None, web_preview=NS(photo=True), file=None)]


class AlbumTest(unittest.IsolatedAsyncioTestCase):
    async def test_an_image_sent_as_a_file_goes_as_a_photo(self):
        from sender import Sender
        client = ImageFileClient()
        ids = await Sender(client).album(th.HIRING, th.SRC, [5, 6], "cap")
        self.assertEqual(ids, [900, 901])
        self.assertEqual(client.sent[0], "media-5", "a photo goes by reference")
        self.assertEqual((client.sent[1].name, client.sent[1].getvalue()), ("back.png", b"png bytes"))

    async def test_the_picture_of_a_link_preview_goes_as_a_photo(self):
        from sender import Sender
        client = PreviewClient()
        await Sender(client).album(th.HIRING, th.SRC, [7], "cap")
        self.assertEqual((client.sent[0].name, client.sent[0].getvalue()), ("photo.jpg", b"png bytes"))


if __name__ == "__main__":
    unittest.main()
