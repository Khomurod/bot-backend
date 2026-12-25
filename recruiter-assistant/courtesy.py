"""Two of the owner's habits that the model alone kept getting wrong (9 December 2026).

- "bro": the owner says it to some recruiters and never to a woman. A rule in the prompt was not
  enough (a draft to a woman said "85 berse bomadimi bro?"), so a draft may say "bro" only in a chat
  where the owner himself has written it; anywhere else the word is taken out.
- A recruiter the owner already talks to gets an opening like anyone else (the owner, 16 December
  2026: "that is not a reason to ask me", and again on 25 December). It still waits when their last
  message, less than a day old, has no answer yet (an opening would push it out of sight), or when
  nearly the same post is in the chat from the last week (the same driver?).

Reads only; when Telegram cannot be read, the safe answer is taken ("bro" out, no hold).
"""
import re
from datetime import timedelta

BRO = re.compile(r"\bbro\b", re.IGNORECASE)
_BRO_WORD = re.compile(r"[\s,]*\bbro\b[\s,]*", re.IGNORECASE)
UNANSWERED = "their last message in your chat has no answer yet: answer there, or ✅ to send this opening"
SAME_POST = "nearly the same post is already in your chat with this recruiter: same driver?"
UNANSWERED_WITHIN = timedelta(hours=24)
SAME_WITHIN = timedelta(days=7)
# Of all the words in two posts, how many are in both. Checked on the openings of 14-25 December 2026.
SAME_SHARE = 0.6
MIN_WORDS = 8
HISTORY = 60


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


def _words(text):
    return set(re.findall(r"\w{3,}", str(text or "").lower()))


def same_post(a, b):
    """Whether two posts say nearly the same (a repost with a word changed); short ones never do."""
    one, two = _words(a), _words(b)
    return min(len(one), len(two)) >= MIN_WORDS and len(one & two) / len(one | two) >= SAME_SHARE


async def opening_hold(reader, post, now):
    """Why an opening to this post's author waits for the owner's ✅, from the chat with them, or None."""
    if not post.sender_id:
        return None
    try:
        history = await reader.history(int(post.sender_id), HISTORY)
    except Exception:  # noqa: BLE001 - an unreadable chat is treated as new (the hub's checks still stand)
        return None
    dated = [m for m in history if m.date]
    if dated and not dated[-1].from_owner and now - dated[-1].date <= UNANSWERED_WITHIN:
        return UNANSWERED
    if any(now - m.date <= SAME_WITHIN and same_post(m.text, post.text) for m in dated):
        return SAME_POST
    return None
