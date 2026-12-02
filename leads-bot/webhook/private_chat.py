"""
The leads bot in a recruiter's PRIVATE chat (owner, 2 December 2026).

The group keeps everything as before. A recruiter presses /start here, an
administrator links them to their number in Wenze (Settings -> Recruiters &
Numbers), and from then on the leads and texts on that number also arrive
here. A REPLY to one of those messages goes out as SMS exactly as a reply in
the group does; that path is connect_command._handle_leads_hub_reply, which
accepts private chats for it.

This module answers only the rest of a private chat:

  /start            remembered by the Node hub (so the administrator can pick
                    the person) and answered with what the hub says: linked,
                    or how to get linked.
  anything else     that is not a reply: one line on how to answer a candidate.

The hub decides who is linked; nothing here trusts the message for that.
"""
import logging

import httpx

from config import LEADS_INTERNAL_SHARED_SECRET, LOCAL_API_BASE_URL

from .telegram_client import _send_telegram_to_chat

logger = logging.getLogger(__name__)

NOT_A_REPLY_HINT = (
    "To answer a candidate by SMS, reply to their message here: swipe left on it "
    "(or tap it and choose Reply), then type. Press /start to check that you are linked."
)
START_FAILED = "Could not reach Wenze right now. Please press /start again in a minute."


def _is_private(message: dict) -> bool:
    return (message.get("chat") or {}).get("type") == "private"


def _is_start_command(text: str) -> bool:
    """`/start`, `/start@ThisBot`, or `/start <payload>` from a deep link."""
    first_token = (text or "").strip().split(maxsplit=1)[0] if (text or "").strip() else ""
    return first_token.lower().split("@", 1)[0] == "/start"


async def _request_leads_bot_start(sender: dict) -> dict:
    """Tell the Node hub this person pressed /start; it answers with the reply text."""
    if not LEADS_INTERNAL_SHARED_SECRET:
        raise RuntimeError("LEADS_INTERNAL_SHARED_SECRET is not configured")
    url = f"{LOCAL_API_BASE_URL.rstrip('/')}/api/internal/leads-bot/start"
    payload = {
        "telegramUserId": sender.get("id"),
        "firstName": sender.get("first_name"),
        "lastName": sender.get("last_name"),
        "username": sender.get("username"),
    }
    headers = {"x-internal-shared-secret": LEADS_INTERNAL_SHARED_SECRET}
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(url, json=payload, headers=headers)
        data = resp.json() if resp.content else {}
        if not resp.is_success:
            raise RuntimeError(data.get("error") or resp.text[:300])
        return data


async def _handle_private_message(message: dict) -> bool:
    """Answer /start and non-replies in a private chat. True when it handled the message.

    A REPLY is left alone (False) so the SMS relay can take it.
    """
    if not _is_private(message):
        return False
    sender = message.get("from") or {}
    if sender.get("is_bot"):
        return True
    chat_id = (message.get("chat") or {}).get("id")
    text = (message.get("text") or "").strip()

    if _is_start_command(text):
        try:
            result = await _request_leads_bot_start(sender)
            reply = str(result.get("reply") or "").strip() or START_FAILED
        except Exception as exc:
            logger.warning("Leads bot /start could not reach the hub: %s", exc)
            reply = START_FAILED
        await _send_telegram_to_chat(chat_id, reply)
        return True

    if message.get("reply_to_message"):
        return False

    await _send_telegram_to_chat(chat_id, NOT_A_REPLY_HINT, reply_to_message_id=message.get("message_id"))
    return True
