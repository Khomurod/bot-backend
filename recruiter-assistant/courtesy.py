"""Two of the owner's habits that the model alone kept getting wrong (9 December 2026).

- "bro": the owner says it to some recruiters and never to a woman. A rule in the prompt was not
  enough (a draft to a woman said "85 berse bomadimi bro?"), so a draft may say "bro" only in a chat
  where the owner himself has written it; anywhere else the word is taken out.
- A recruiter the owner already talks to: a cold "Hello / still available?" about a post of theirs
  reads as if the owner forgot them (an existing partner's request for a driver was answered that
  way). Such an opening waits for the owner's ✅, whatever the mode.

Reads only; when Telegram cannot be read, the safe answer is taken ("bro" out, no hold).
"""
import re

BRO = re.compile(r"\bbro\b", re.IGNORECASE)
_BRO_WORD = re.compile(r"[\s,]*\bbro\b[\s,]*", re.IGNORECASE)
KNOWN_RECRUITER = "you already have a chat with this recruiter: answer there, or ✅ to send this opening"


def without_bro(text):
    """The text with every "bro" taken out and the spacing and commas tidied."""
    out = _BRO_WORD.sub(" ", str(text or ""))
    out = re.sub(r"\s+([?!.])", r"\1", out)
    return re.sub(r"\s{2,}", " ", out).strip(" ,")


async def owner_says_bro(reader, chat_id):
    """Whether the owner has written "bro" in this chat (Telegram search, owner's own messages only)."""
    try:
        found = await reader.search(int(chat_id), "bro", 20)
    except Exception:  # noqa: BLE001 - not knowing means not saying it
        return False
    return any(m.from_owner and BRO.search(m.text or "") for m in found)


async def mind_bro(decision, reader, chat_id):
    """The decision with "bro" taken out of its messages to this chat, unless the owner says it here."""
    messages = list(decision.get("messages") or [])
    if not any(BRO.search(str(m)) for m in messages) or await owner_says_bro(reader, chat_id):
        return decision
    kept = [m for m in (without_bro(m) for m in messages) if m]
    return {**decision, "messages": kept}


async def known_recruiter(reader, author_id):
    """Whether the owner's private chat with this person already has messages."""
    try:
        return bool(await reader.history(int(author_id), 3))
    except Exception:  # noqa: BLE001 - an unreadable chat is treated as new (the hub's checks still stand)
        return False
