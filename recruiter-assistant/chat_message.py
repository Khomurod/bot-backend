"""One Telegram message, as the rest of the worker sees it. Pure.

Built by telegram_io.py from Telethon's objects, so nothing past that file
knows Telethon exists — which is what lets the tests run without it.
"""
from dataclasses import dataclass
from datetime import datetime
from typing import Optional


@dataclass(frozen=True)
class ChatMessage:
    id: int
    chat_id: int
    text: str = ""
    from_owner: bool = False
    sender_id: Optional[int] = None
    sender_name: str = ""
    date: Optional[datetime] = None
    media: str = ""
    reply_to: Optional[int] = None
    mentions_owner: bool = False
    sender_username: str = ""
    # Links and people the text points at: hidden URLs ("3rd party's referral") and @-mentions.
    links: tuple = ()
    # A forward is somebody else's words, never learned from as the owner's (examples.py).
    forwarded: bool = False
    # Whose message a forward copies, when Telegram says (8 December 2026: the opening's forwarded
    # post was read as the owner's own offer).
    forwarded_from: str = ""
    # Photos and files sent together share an album id (0 = not in an album).
    album: int = 0


def forward_name(message, display_name):
    """Who wrote the message a forward copies: the hidden name, or the person or chat Telegram names.

    `message` is Telethon's; `display_name` is Telethon's utils.get_display_name (passed in, so
    this file stays free of Telethon).
    """
    fwd = getattr(message, "forward", None)
    if fwd is None:
        return ""
    name = getattr(fwd, "from_name", None) or ""
    for entity in (getattr(fwd, "sender", None), getattr(fwd, "chat", None)):
        if not name and entity is not None:
            name = display_name(entity)
    return str(name or "")[:80]
