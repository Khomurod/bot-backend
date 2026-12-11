"""11 December 2026: the owner's words on drafts waiting for ✅ ("send the April draft", "skip all old
drafts", "change it to: ..., then send") and on messages the app sent ("edit the last message to
Dayana to ...", "delete what you sent to Kevin"). Made-up chats, people and ids.
"""
import json
import unittest
from datetime import datetime, timedelta, timezone

import commands
from chat_message import ChatMessage
from outbox import Outbox
from owner_acts import OwnerActs
from sender import SendError, Sender

NOW = datetime(2026, 12, 11, 18, 0, tzinfo=timezone.utc)
CHAT, OTHER = 501, 502
WAITING = [{"id": "9", "chat": "Rec A", "chatId": str(CHAT), "since": "2026-12-11T10:02:00Z", "messages": ["how many years?"]},
           {"id": "10", "chat": "Rec B", "chatId": str(OTHER), "since": "2026-12-11T11:15:00Z", "messages": ["ok"]}]
SENT = [{"ref": f"{CHAT}:77", "chat": "Rec A", "sentAt": "2026-12-11T17:00:00Z", "words": "gtg bro"},
        {"ref": f"{CHAT}:78", "chat": "Rec A", "sentAt": "2026-12-11T17:01:00Z", "words": "send cdl"},
        {"ref": f"{OTHER}:90", "chat": "Rec B", "sentAt": "2026-12-11T16:00:00Z", "words": "ok"}]
CONTEXT = {"waitingDrafts": WAITING, "sentByApp": SENT}


class Hub:
    def __init__(self):
        self.drafts, self.records = [], []

    async def owner_drafts(self, owner_message_id, op, ids, messages=()):
        self.drafts.append((owner_message_id, op, list(ids), list(messages)))
        result = {"send": "approved", "skip": "skipped", "edit_send": "approved"}[op]
        return {"results": [{"id": i, "chat": "Rec A", "result": result} for i in ids]}

    async def record(self, event):
        self.records.append(event)
        return {"inserted": True, "notified": True}


class Reader:
    def __init__(self, messages=()):
        self.messages = {m.id: m for m in messages}

    async def by_ids(self, chat_id, ids):
        return [self.messages.get(int(i)) for i in ids]

    async def history(self, chat_id, limit=20):
        return list(self.messages.values())


class PreSend:
    def __init__(self, flag=None):
        self.flag, self.seen = flag, []

    async def check(self, decision, **kw):
        self.seen.append((decision, kw))
        if self.flag:
            return {**decision, "held_by": [f"pre-send check: {self.flag}"]}, 0.001
        return decision, 0.001


def mine(i, text, hours=1, owner=True):
    return ChatMessage(id=i, chat_id=CHAT, text=text, from_owner=owner, sender_id=None if owner else 601,
                       date=NOW - timedelta(hours=hours))


def acts(reader=None, presend=None, mode="ask"):
    hub, check = Hub(), presend or PreSend()
    return OwnerActs(reader or Reader(), hub, lambda: {"mode": mode}, lambda: check,
                     lambda: {"max_cpm": 85, "max_fee_usd": 1000}, clock=lambda: NOW), hub, check


def act(kind, ids=(), messages=(), all_=False, unsure=False):
    return {"kind": kind, "ids": list(ids), "messages": list(messages), "all": all_, "unsure": unsure}


class DraftsTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_draft_named_is_sent_and_the_owner_is_told(self):
        a, hub, _ = acts()
        text, choices = await a.run(act("send_drafts", ["9"]), CONTEXT, owner_message_id="5", command="send the Rec A draft")
        self.assertEqual(hub.drafts, [("5", "send", ["9"], [])])
        self.assertEqual((text, choices), ("Sending: Rec A (draft #9)", None))

    async def test_words_that_fit_several_drafts_ask_which_one_and_move_nothing(self):
        a, hub, _ = acts()
        for x in (act("send_drafts", ["9", "10"]), act("send_drafts", ["9"], unsure=True), act("send_drafts", ["404"])):
            text, choices = await a.run(x, CONTEXT, owner_message_id="5", command="send the draft")
            self.assertTrue(text.startswith("Which draft do you mean?"))
            self.assertEqual([c["value"] for c in choices], ["the draft 9", "the draft 10"])
        self.assertEqual(hub.drafts, [], "an id that is not waiting is never used")

    async def test_all_old_drafts_are_skipped_and_all_means_all(self):
        a, hub, _ = acts()
        await a.run(act("skip_drafts", ["9", "10"]), CONTEXT, owner_message_id="5", command="skip all old drafts")
        await a.run(act("send_drafts", ["9", "10"], all_=True), CONTEXT, owner_message_id="5", command="send all")
        self.assertEqual([d[1:3] for d in hub.drafts], [("skip", ["9", "10"]), ("send", ["9", "10"])])

    async def test_a_rewritten_draft_goes_through_the_guards_and_the_pre_send_check(self):
        a, hub, check = acts()
        await a.run(act("edit_draft", ["9"], ["how many   yrs of exp?"]), CONTEXT, owner_message_id="5", command="change it")
        self.assertEqual(hub.drafts, [("5", "edit_send", ["9"], ["how many yrs of exp?"])])
        self.assertEqual(check.seen[0][1]["to"], "Rec A")
        a, hub, _ = acts()
        text, _c = await a.run(act("edit_draft", ["9"], ["we pay 95 cpm"]), CONTEXT, owner_message_id="5", command="x")
        self.assertTrue(text.startswith("Not sent:"))
        self.assertIn("The draft still waits.", text)
        a, hub, _ = acts(presend=PreSend("wrong_fact: he has 3 years"))
        text, _c = await a.run(act("edit_draft", ["9"], ["he has 5 years, right?"]), CONTEXT, owner_message_id="5", command="x")
        self.assertIn("the pre-send check stopped it", text)
        self.assertEqual(hub.drafts, [])

    async def test_nothing_is_sent_unless_the_mode_sends_but_skipping_works(self):
        a, hub, _ = acts(mode="shadow")
        text, _c = await a.run(act("send_drafts", ["9"]), CONTEXT, owner_message_id="5", command="send it")
        self.assertIn("Ask me first or Auto", text)
        await a.run(act("skip_drafts", ["9"]), CONTEXT, owner_message_id="5", command="skip it")
        self.assertEqual([d[1] for d in hub.drafts], ["skip"])


class SentTest(unittest.IsolatedAsyncioTestCase):
    async def test_an_edit_of_a_message_the_app_sent_is_a_preview_for_the_owners_tick(self):
        a, hub, check = acts(Reader([mine(77, "gtg bro")]))
        text, _c = await a.run(act("edit_sent", [f"{CHAT}:77"], ["gtg by safety"]), CONTEXT, owner_message_id="5",
                               command="edit the last message to Rec A")
        self.assertEqual(text, "The preview is in the Wenze bot: press ✅ there to edit it.")
        e = hub.records[0]
        self.assertEqual((e["source"], e["action"], e["chatId"]), ("command", "edit_sent", str(CHAT)))
        self.assertEqual(e["draft"], {"sent_ids": [77], "old": ["gtg bro"], "messages": ["gtg by safety"],
                                      "command": "edit the last message to Rec A"})
        self.assertEqual(len(check.seen), 1, "the pre-send check read the new words")

    async def test_a_delete_names_its_messages_and_waits_for_the_tick(self):
        a, hub, _ = acts(Reader([mine(77, "gtg bro"), mine(78, "send cdl")]))
        text, _c = await a.run(act("delete_sent", [f"{CHAT}:77", f"{CHAT}:78"]), CONTEXT, owner_message_id="5", command="delete")
        self.assertIn("press ✅ there to delete it", text)
        self.assertEqual((hub.records[0]["action"], hub.records[0]["draft"]["sent_ids"]), ("delete_sent", [77, 78]))

    async def test_only_what_the_app_sent_still_there_and_still_editable(self):
        a, hub, _ = acts(Reader([mine(77, "gtg bro", hours=50), mine(79, "typed by hand")]))
        text, choices = await a.run(act("edit_sent", [f"{CHAT}:79"], ["x"]), CONTEXT, owner_message_id="5", command="x")
        self.assertTrue(text.startswith("Which message do you mean?"), "79 is not in what the app sent")
        text, _c = await a.run(act("edit_sent", [f"{CHAT}:77"], ["x"]), CONTEXT, owner_message_id="5", command="x")
        self.assertIn("Too old to edit", text)
        a, hub2, _ = acts(Reader([]))
        text, _c = await a.run(act("delete_sent", [f"{CHAT}:78"]), CONTEXT, owner_message_id="5", command="x")
        self.assertIn("not in the chat any more", text)
        text, _c = await a.run(act("delete_sent", [f"{CHAT}:77", f"{OTHER}:90"]), CONTEXT, owner_message_id="5", command="x")
        self.assertIn("One chat at a time", text)
        self.assertEqual(hub.records + hub2.records, [])


class FixClient:
    def __init__(self, found):
        self.found, self.edits, self.deletes = found, [], []

    async def get_messages(self, chat, ids=None):
        if isinstance(ids, list):
            return [self.found.get(i) for i in ids]
        return self.found.get(ids)

    async def edit_message(self, chat, message_id, text):
        self.edits.append((chat, message_id, text))

    async def delete_messages(self, chat, ids, revoke=True):
        self.deletes.append((chat, ids, revoke))


class TgMessage:
    def __init__(self, text, out=True):
        self.message, self.out = text, out


class SenderFixTest(unittest.IsolatedAsyncioTestCase):
    async def test_an_edit_only_of_our_own_message_still_saying_what_the_preview_showed(self):
        client = FixClient({77: TgMessage("gtg  bro"), 78: TgMessage("changed by hand"), 79: TgMessage("theirs", out=False)})
        sender = Sender(client)
        self.assertEqual(await sender.edit_sent(CHAT, 77, "gtg by safety", "gtg bro"), [77])
        with self.assertRaises(SendError):
            await sender.edit_sent(CHAT, 78, "x", "gtg bro")
        with self.assertRaises(SendError):
            await sender.edit_sent(CHAT, 79, "x", "theirs")
        self.assertEqual(client.edits, [(CHAT, 77, "gtg by safety")])

    async def test_a_delete_is_for_everyone_and_all_or_nothing(self):
        client = FixClient({77: TgMessage("a"), 78: TgMessage("b"), 79: TgMessage("c", out=False)})
        sender = Sender(client)
        await sender.delete_sent(CHAT, [77, 78])
        with self.assertRaises(SendError):
            await sender.delete_sent(CHAT, [77, 79])
        self.assertEqual(client.deletes, [(CHAT, [77, 78], True)])


class FixSender:
    def __init__(self):
        self.calls = []

    async def edit_sent(self, chat_id, message_id, text, old_text):
        self.calls.append(("edit", chat_id, message_id, text, old_text))
        return [message_id]

    async def delete_sent(self, chat_id, ids):
        self.calls.append(("delete", chat_id, ids))
        return []


class OneHub:
    def __init__(self, item):
        self.item, self.results = item, []

    async def approved(self):
        items, self.item = ([self.item] if self.item else []), None
        return items

    async def result(self, event_id, outcome, error=None, sent=None):
        self.results.append((outcome, error, sent))


class OutboxFixTest(unittest.IsolatedAsyncioTestCase):
    def item(self, action, chat=CHAT, **draft):
        return {"id": "1", "source": "command", "action": action, "chatId": str(chat), "messageIds": [], "draft": draft}

    async def test_the_approved_fix_is_done_in_an_allowed_chat_only(self):
        sender, hub = FixSender(), OneHub(self.item("edit_sent", sent_ids=[77], old=["gtg bro"], messages=["gtg by safety"]))
        await Outbox(Reader(), sender, hub, log=lambda *_: None, allowed_ids=lambda: {CHAT}).run_once()
        self.assertEqual(sender.calls, [("edit", CHAT, 77, "gtg by safety", "gtg bro")])
        self.assertEqual(hub.results, [("sent", None, [{"chatId": str(CHAT), "messageId": "77"}])])
        sender, hub = FixSender(), OneHub(self.item("delete_sent", sent_ids=[77, 78], old=["a", "b"]))
        await Outbox(Reader(), sender, hub, log=lambda *_: None, allowed_ids=lambda: {CHAT}).run_once()
        self.assertEqual(sender.calls, [("delete", CHAT, [77, 78])])
        sender, hub = FixSender(), OneHub(self.item("delete_sent", chat=OTHER, sent_ids=[90]))
        await Outbox(Reader(), sender, hub, log=lambda *_: None, allowed_ids=lambda: {CHAT}).run_once()
        self.assertEqual((sender.calls, hub.results[0][0]), ([], "failed"))


class CommandBrain:
    def __init__(self, answer):
        self.answer = answer

    async def command(self, model, system, user_text):
        return {"text": json.dumps(self.answer), "usage": {"input_tokens": 10, "output_tokens": 10}, "model": model}


class InboxHub:
    def __init__(self):
        self.answers, self.records, self.sent = [], [], False

    async def inbox(self, wait):
        if self.sent:
            return {"messages": []}
        self.sent = True
        return {"messages": [{"id": "5", "text": "send the Rec A draft"}], "context": {"spentTodayUsd": 0, **CONTEXT}}

    async def answer(self, message_id, text, change, choices=None):
        self.answers.append((text, change, choices))

    async def record(self, event):
        self.records.append(event)


class FakeActs:
    def __init__(self):
        self.calls = []

    async def run(self, act, context, *, owner_message_id, command):
        self.calls.append((act["kind"], owner_message_id, command, len(context["waitingDrafts"])))
        return "Sending: Rec A (draft #9)", None


class RoutingTest(unittest.IsolatedAsyncioTestCase):
    async def test_words_on_drafts_go_to_the_owner_acts_with_the_owners_message(self):
        answer = {"reply": "unused", "change": {"kind": "none", "summary": "", "settings": [], "rules_add": [], "rules_replace": []},
                  "telegram_task": "", "question": "", "act": act("send_drafts", ["9"])}
        hub, fake = InboxHub(), FakeActs()
        await commands.Commander(CommandBrain(answer), hub, lambda: {"dailyBudgetUsd": 20}, acts=fake).run_once(0)
        self.assertEqual(fake.calls, [("send_drafts", "5", "send the Rec A draft", 2)])
        self.assertEqual(hub.answers, [("Sending: Rec A (draft #9)", {"kind": "none"}, None)])


if __name__ == "__main__":
    unittest.main()
