"""The owner's Telegram account, READ ONLY here (sender.py is the only writer).

This module can connect, read chats and listen for new messages. It has NO
function that sends, forwards, edits, deletes, pins or marks anything as read:
reading history with get_messages leaves the owner's unread counters exactly
as they were. test_read_only.py scans every file in this folder for those calls.

The login is a Telethon StringSession made once by login.py for a separate
device ("Wenze Recruiter Assistant" in the owner's Telegram → Devices).
"""
from telethon import TelegramClient, events, utils
from telethon.sessions import StringSession
from telethon.tl.functions.messages import GetDialogFiltersRequest
from telethon.tl.types import User

import scanning
from chat_message import ChatMessage, forward_name

DEVICE = {
    "device_model": "Wenze Recruiter Assistant",
    "system_version": "server",
    "app_version": "1.0",
}


class LoginInvalid(Exception):
    """The saved session no longer logs in (revoked, or used somewhere else)."""


def _media_label(message):
    if getattr(message, "sticker", None):
        return "sticker"
    if getattr(message, "voice", None):
        return "voice message"
    if getattr(message, "photo", None):
        return "photo"
    if getattr(message, "video", None):
        return "video"
    if getattr(message, "document", None):
        name = getattr(getattr(message, "file", None), "name", None)
        return f"document: {name}" if name else "document"
    if getattr(getattr(message, "web_preview", None), "photo", None):
        # 9 December 2026: a CDL came as a link whose preview shows it; that counts as a document.
        return "link photo"
    return ""


class TelegramReader:
    def __init__(self, api_id, api_hash, session, *, flood_sleep_threshold=120):
        self.client = TelegramClient(
            StringSession(session),
            int(api_id),
            api_hash,
            flood_sleep_threshold=flood_sleep_threshold,
            **DEVICE,
        )
        self.me_id = None
        self.me_name = None
        self.me_username = None

    async def start(self):
        await self.client.connect()
        if not await self.client.is_user_authorized():
            raise LoginInvalid("the Telegram session is not logged in")
        me = await self.client.get_me()
        self.me_id = me.id
        self.me_name = utils.get_display_name(me)
        self.me_username = (me.username or "").lower() or None
        # A StringSession carries no entity cache: one pass over the dialogs lets
        # every chat id below be resolved without asking Telegram per message.
        await self.client.get_dialogs()

    @staticmethod
    def _links(message):
        links = []
        for entity in getattr(message, "entities", None) or []:
            url = getattr(entity, "url", None)
            user_id = getattr(entity, "user_id", None)
            if url:
                links.append(str(url))
            elif user_id:
                links.append(f"tg://user?id={user_id}")
        return tuple(links[:10])

    def _convert(self, message):
        sender = getattr(message, "sender", None)
        text = message.message or ""
        mentions = bool(self.me_username) and f"@{self.me_username}" in text.lower()
        return ChatMessage(
            id=message.id,
            chat_id=message.chat_id,
            text=text,
            from_owner=bool(message.out),
            sender_id=message.sender_id,
            sender_name=utils.get_display_name(sender) if sender else "",
            date=message.date,
            media=_media_label(message),
            reply_to=getattr(message, "reply_to_msg_id", None),
            mentions_owner=mentions,
            sender_username=(getattr(sender, "username", None) or "") if sender else "",
            links=self._links(message),
            forwarded=getattr(message, "fwd_from", None) is not None,
            forwarded_from=forward_name(message, utils.get_display_name),
            album=int(getattr(message, "grouped_id", None) or 0),
        )

    @staticmethod
    def _real(messages):
        # Service messages (joins, pins, title changes) are not conversation.
        return [m for m in messages if getattr(m, "action", None) is None]

    async def folders(self):
        """The owner's Telegram folders: {id: {"title": str, "peers": set of marked chat ids}}.

        Only the chats a folder lists by name count; a folder made of rules
        ("all groups", "all contacts") lists none, so it reads as empty.
        """
        result = await self.client(GetDialogFiltersRequest())
        found = {}
        for f in getattr(result, "filters", result) or []:
            folder_id = getattr(f, "id", None)
            if not folder_id:
                continue
            title = getattr(f, "title", "")
            title = getattr(title, "text", title) or ""
            peers = list(getattr(f, "include_peers", None) or []) + list(getattr(f, "pinned_peers", None) or [])
            found[folder_id] = {"title": str(title), "peers": {utils.get_peer_id(p) for p in peers}}
        return found

    async def folder_peer_ids(self, folder_id):
        """The chats listed in one Telegram folder, as marked ids."""
        if not folder_id:
            return set()
        return set((await self.folders()).get(folder_id, {}).get("peers", set()))

    def me_info(self):
        return {"id": self.me_id, "name": self.me_name, "username": self.me_username}

    async def resolve(self, target):
        """A recipient as the model names it ("@username" or a chat id) → a marked chat id."""
        text = str(target or "").strip()
        if text.lstrip("-").isdigit():
            return int(text)
        if text.startswith("@") and len(text) > 1:
            return utils.get_peer_id(await self.client.get_input_entity(text[1:]))
        raise ValueError("not a chat id or @username")

    async def chat_info(self, chat_id):
        entity = await self.client.get_entity(chat_id)
        return {"title": utils.get_display_name(entity), "is_private": isinstance(entity, User)}

    async def newest_id(self, chat_id):
        found = await self.client.get_messages(chat_id, limit=1)
        return found[0].id if found else 0

    async def posts_after(self, chat_id, min_id, since, limit=3000):
        """Every message newer than `min_id` and sent after `since`, oldest first, for a group's pass
        (group_scan.py). Telegram gives the newest first, so a small `limit` would drop the older ones:
        this one is twice the busiest group's day (December 2026), only against a runaway read."""
        return await self._since(self.client.iter_messages(chat_id, min_id=int(min_id), limit=limit), since)

    async def messages_since(self, chat_id, since, limit=1500):
        """Messages sent after `since` (at most `limit`, the newest), oldest first. For learning."""
        # A second between pages of history, so a long first read stays far from Telegram's limits.
        return await self._since(self.client.iter_messages(chat_id, limit=limit, wait_time=1), since)

    async def _since(self, newest_first, since):
        return [self._convert(m) for m in self._real(await scanning.oldest_first(newest_first, since))]

    async def history(self, chat_id, limit=20):
        """The last `limit` messages, oldest first."""
        found = await self.client.get_messages(chat_id, limit=limit)
        return [self._convert(m) for m in reversed(self._real(found))]

    async def history_until(self, chat_id, message_id, limit=20):
        """The last `limit` messages up to and including `message_id`, oldest first (a replay)."""
        found = await self.client.get_messages(chat_id, limit=limit, max_id=int(message_id) + 1)
        return [self._convert(m) for m in reversed(self._real(found))]

    async def messages_from(self, chat_id, user_id, before, limit=50):
        """One person's last `limit` messages in a chat, sent before `before`, oldest first. For the Safety
        relay (relay_source.py): which watched group a recruiter offered a driver in."""
        found = await self.client.get_messages(int(chat_id), from_user=int(user_id), offset_date=before,
                                               limit=int(limit))
        return [self._convert(m) for m in reversed(self._real(found))]

    # ---- for the owner's commands (tasks.py): reading only ------------------

    async def chat_brief(self, chat_id):
        entity = await self.client.get_entity(int(chat_id))
        return {
            "id": int(chat_id), "title": utils.get_display_name(entity),
            "username": getattr(entity, "username", None) or "", "is_private": isinstance(entity, User),
        }

    async def before(self, chat_id, before_id=0, limit=30):
        """Up to `limit` messages older than `before_id` (0 = the newest), oldest first."""
        found = await self.client.get_messages(int(chat_id), limit=int(limit), max_id=int(before_id or 0))
        return [self._convert(m) for m in reversed(self._real(found))]

    async def search(self, chat_id, query, limit=30):
        found = await self.client.get_messages(int(chat_id), search=str(query), limit=int(limit))
        return [self._convert(m) for m in reversed(self._real(found))]

    async def by_ids(self, chat_id, ids):
        """The messages with these ids in this chat; None for one that is not there."""
        found = await self.client.get_messages(int(chat_id), ids=[int(i) for i in ids])
        return [self._convert(m) if m is not None and getattr(m, "action", None) is None else None for m in found]

    async def person(self, user_id):
        entity = await self.client.get_entity(int(user_id))
        if not isinstance(entity, User):
            raise ValueError("not a person")
        return {"id": entity.id, "name": utils.get_display_name(entity), "username": entity.username or ""}

    async def attachment(self, chat_id, message_id, max_bytes=3_000_000):
        """A photo, an image file or a PDF at full size, in memory only (never written to disk), for the
        owner's command to read a CDL or an MVR (tasks.py): (bytes, media type), or (None, None) when it is
        something else or too big."""
        found = await self.client.get_messages(int(chat_id), ids=int(message_id))
        if found is None or not getattr(found, "media", None):
            return None, None
        if getattr(found, "photo", None) or _media_label(found) == "link photo":
            mime = "image/jpeg"
        else:
            mime = str(getattr(getattr(found, "file", None), "mime_type", "") or "")
        if mime not in ("image/jpeg", "image/png", "application/pdf"):
            return None, None
        data = await self.client.download_media(found, file=bytes)
        return (data, mime) if data and len(data) <= max_bytes else (None, None)

    async def thumbnail(self, chat_id, message_id, max_bytes=150_000):
        """A small picture of a photo or file, in memory only (never written to disk); None when it has none."""
        found = await self.client.get_messages(int(chat_id), ids=int(message_id))
        if found is None or not getattr(found, "media", None):
            return None
        for thumb in (1, 0):
            try:
                data = await self.client.download_media(found, file=bytes, thumb=thumb)
            except Exception:  # noqa: BLE001 - no picture of that size: try the smaller one
                data = None
            if data and len(data) <= max_bytes:
                return data
        return None

    def on_incoming(self, handler):
        """Call `handler(chat_id)` for every incoming message in any chat."""

        async def _on_new(event):
            await handler(event.chat_id)

        self.client.add_event_handler(_on_new, events.NewMessage(incoming=True))

    def on_outgoing(self, handler):
        """Call `handler(chat_id, message_id)` for every message the owner's account sends (the owner, or this
        worker): a chat the owner answered no longer needs the drafts waiting for it."""

        async def _on_sent(event):
            await handler(event.chat_id, event.id)

        self.client.add_event_handler(_on_sent, events.NewMessage(outgoing=True))

    async def run_until_disconnected(self):
        await self.client.run_until_disconnected()

    async def stop(self):
        await self.client.disconnect()
