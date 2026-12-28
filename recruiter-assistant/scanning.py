"""Posts in a recruiter group: what the model reads with them, and how a scan is summed up. Pure.

8 December 2026: a post that replied to the recruiter's own earlier message about the same
driver (a bad record admitted there) was offered, because only the reply was read. The
messages the posts reply to now go to the model with them (prompts.scan_user_text).

`post_key` lets the hub see the same post put in two groups (services/recruiterAssistant/
repeats.js): one driver, one opening message.
"""
import hashlib
import re

MAX_REPLIED = 20
_NOT_WORD = re.compile(r"[^0-9a-z]+")


async def oldest_first(newest_first, since):
    """The messages of an async iterator that starts at the newest, back to `since`, oldest first."""
    found = []
    async for message in newest_first:
        if message.date and message.date < since:
            break
        found.append(message)
    return found[::-1]


def post_key(text):
    """The same words in the same order give the same key, whatever the spacing, case or emoji."""
    words = _NOT_WORD.sub(" ", str(text or "").lower()).split()
    if not words:
        return None
    return hashlib.sha256(" ".join(words).encode("utf-8")).hexdigest()[:16]


def replied_ids(posts):
    """The ids the posts reply to that are not among the posts themselves, oldest first."""
    own = {p.id for p in posts}
    wanted = {int(p.reply_to) for p in posts if p.reply_to and int(p.reply_to) not in own}
    return sorted(wanted)[-MAX_REPLIED:]


def summary_tail(found, offered, bar):
    """What a scan did with the model's picks, for the record the owner can read on the page."""
    stopped = [m for m in found if m.get("stopped")]
    unsure = [m for m in found if m.get("unsure") and not m.get("stopped")]
    tail = f", {len(offered)} picked"
    if unsure:
        tail += f", {len(unsure)} not offered (under {bar}% sure)"
    if stopped:
        flags = "; ".join(f"#{m['message_id']}: {', '.join(m['stopped'])}" for m in stopped[:5])
        tail += f", {len(stopped)} stopped by a red flag ({flags})"
    return tail
