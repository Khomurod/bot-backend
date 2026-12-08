"""Where reading a chat starts, the first time it is read. Pure.

docs/architecture/recruiter-assistant.md → Where it reads, and when. A chat
seen for the first time (added to the folder by hand, or one the assistant
opened itself) is not answered from its whole history: reading starts at its
newest message. Except for what is still waiting for the owner and is recent:
the other side's messages after the owner's last one, written within the last
two hours, are answered as new (the owner, 8 December 2026, after replies to
chats the assistant had opened were never answered).
"""
from datetime import timedelta

WINDOW = timedelta(hours=2)


def start_point(history, now, window=WINDOW):
    """history: the newest messages, oldest first. @returns (cursor id, whether recent ones wait)."""
    if not history:
        return 0, False
    newest = history[-1]
    owner = [m.id for m in history if m.from_owner]
    last_owner = max(owner) if owner else 0
    waiting = [m for m in history if not m.from_owner and m.id > last_owner
               and m.date is not None and now - m.date <= window]
    if not waiting:
        return newest.id, False
    return waiting[0].id - 1, True
