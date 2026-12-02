"""The leads bot in a recruiter's PRIVATE chat (owner, 2 December 2026).

/start is passed to the Node hub and answered with what the hub says; a plain
message gets one line on how to answer; a REPLY in a private chat goes to the
SMS relay exactly like a reply in the group, with who typed it. Run from the
repo root or leads-bot/. Made-up people.
"""
import os
import unittest
from unittest.mock import AsyncMock, patch

os.environ.setdefault("TELEGRAM_BOT_TOKEN", "test-telegram-token")
os.environ.setdefault("TELEGRAM_CHAT_ID", "-1001234567890")
os.environ.setdefault("WEBHOOK_VERIFY_TOKEN", "test-verify")
os.environ.setdefault("META_APP_SECRET", "test-meta-secret")
os.environ.setdefault("LEADS_INTERNAL_SHARED_SECRET", "test-internal-secret")

import webhook_server  # noqa: F401,E402  (loads config the way production does)
from webhook import connect_command as cc  # noqa: E402
from webhook import private_chat as pc  # noqa: E402

ANNA = {"id": 5001, "is_bot": False, "first_name": "Anna", "last_name": "Testova", "username": "anna_t"}


def private(text=None, reply_to=None, sender=ANNA, message_id=70):
    message = {"message_id": message_id, "chat": {"id": 5001, "type": "private"}, "from": sender}
    if text is not None:
        message["text"] = text
    if reply_to is not None:
        message["reply_to_message"] = {"message_id": reply_to}
    return message


class TestStartCommand(unittest.TestCase):
    def test_start_forms(self):
        self.assertTrue(pc._is_start_command("/start"))
        self.assertTrue(pc._is_start_command("/start@WenzeLeadBots"))
        self.assertTrue(pc._is_start_command("/START payload"))
        self.assertFalse(pc._is_start_command("/connect"))
        self.assertFalse(pc._is_start_command("start"))
        self.assertFalse(pc._is_start_command(""))


class TestPrivateMessages(unittest.IsolatedAsyncioTestCase):
    async def test_start_is_sent_to_the_hub_and_its_answer_is_the_reply(self):
        with patch.object(pc, "_request_leads_bot_start", new_callable=AsyncMock,
                          return_value={"linked": False, "reply": "Hi Anna! Ask an administrator."}) as hub:
            with patch.object(pc, "_send_telegram_to_chat", new_callable=AsyncMock) as send:
                handled = await pc._handle_private_message(private("/start"))
        self.assertTrue(handled)
        hub.assert_awaited_once_with(ANNA)
        send.assert_awaited_once_with(5001, "Hi Anna! Ask an administrator.")

    async def test_start_when_the_hub_is_down_says_try_again(self):
        with patch.object(pc, "_request_leads_bot_start", new_callable=AsyncMock, side_effect=RuntimeError("down")):
            with patch.object(pc, "_send_telegram_to_chat", new_callable=AsyncMock) as send:
                with self.assertLogs(pc.logger, level="WARNING"):
                    await pc._handle_private_message(private("/start"))
        send.assert_awaited_once_with(5001, pc.START_FAILED)

    async def test_a_plain_message_gets_the_how_to_answer_line(self):
        with patch.object(pc, "_send_telegram_to_chat", new_callable=AsyncMock) as send:
            handled = await pc._handle_private_message(private("hello?"))
        self.assertTrue(handled)
        send.assert_awaited_once_with(5001, pc.NOT_A_REPLY_HINT, reply_to_message_id=70)

    async def test_a_reply_and_a_group_message_are_left_to_the_relay(self):
        with patch.object(pc, "_send_telegram_to_chat", new_callable=AsyncMock) as send:
            self.assertFalse(await pc._handle_private_message(private("Can you talk at 3?", reply_to=60)))
            group = {"message_id": 1, "chat": {"id": -100777, "type": "supergroup"}, "from": ANNA, "text": "/start"}
            self.assertFalse(await pc._handle_private_message(group))
        send.assert_not_awaited()

    async def test_a_private_reply_is_relayed_with_who_typed_it(self):
        with patch.object(cc, "_request_telegram_sms_reply", new_callable=AsyncMock, return_value={"status": "ok"}) as relay:
            await cc._handle_leads_hub_reply(private("Can you talk at 3?", reply_to=60, message_id=71))
        relay.assert_awaited_once_with(
            telegram_chat_id=5001,
            reply_to_message_id=60,
            reply_text="Can you talk at 3?",
            user_reply_message_id=71,
            from_name="Anna Testova",
        )

    async def test_a_refusal_from_the_hub_is_shown_in_its_own_words(self):
        refused = RuntimeError("This chat is not linked to a recruiter. Press /start to see how to get linked.")
        refused.status_code = 403
        with patch.object(cc, "_request_telegram_sms_reply", new_callable=AsyncMock, side_effect=refused):
            with patch.object(cc, "_send_telegram_to_chat", new_callable=AsyncMock) as send:
                with self.assertLogs(cc.logger, level="WARNING"):
                    await cc._handle_leads_hub_reply(private("hi", reply_to=60, message_id=72))
        send.assert_awaited_once_with(5001, str(refused), reply_to_message_id=72)


if __name__ == "__main__":
    unittest.main()
