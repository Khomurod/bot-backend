"""The pictures a recruiter sent, for the model to see with the conversation.

11 December 2026: the assistant could not see photos. A CDL, a medical card or a screenshot ("he
can't drive", "no report") came in, and it escalated, asked for the CDL again, or misread it; eight
drivers were posted to HIRING by hand in three days. The recruiter's new photos, image files and
link previews go to the model as image blocks, each after its "#id", in memory only (never written
to disk). What the model may do with them is in prompts.CHAT_JOB; what it may never write (date of
birth, licence number, address) is held back again by privacy.py.

28 December 2026: only the pictures of the newest burst were shown, so when "?" or "CHECK HIM" came
after the photos the model could not see them and asked the owner (10 times in two weeks). What the
same person sent earlier, within a day, is shown too, marked as sent earlier.
"""
import base64
from datetime import timedelta

MAX_PICTURES = 4
MAX_BYTES = 3_000_000
TOTAL_BYTES = 8_000_000
EARLIER_WITHIN = timedelta(hours=24)
PICTURE_LABELS = ("photo", "link photo")


def _picture(message):
    label = str(message.media or "")
    return label in PICTURE_LABELS or (label.startswith("document: ") and label.lower().endswith((".jpg", ".jpeg", ".png")))


def _earlier(history, new):
    """The pictures the writer of the newest message sent before these new ones, within a day."""
    theirs = [m for m in new if not m.from_owner]
    if not theirs:
        return []
    last, first_id = theirs[-1], min(m.id for m in new)
    return [m for m in history if m.id < first_id and not m.from_owner and _picture(m) and m.sender_id == last.sender_id
            and m.date and last.date and last.date - m.date <= EARLIER_WITHIN]


async def blocks(reader, chat_id, new, history=()):
    """[text, image, text, image...] for the recruiter's newest pictures, or [] when there are none."""
    out, total = [], 0
    earlier = _earlier(history, new)
    before = {m.id for m in earlier}
    for m in (earlier + [m for m in new if not m.from_owner and _picture(m)])[-MAX_PICTURES:]:
        try:
            data, mime = await reader.attachment(chat_id, m.id, MAX_BYTES)
        except Exception:  # noqa: BLE001 - a picture that cannot be read stays "[photo]" in the chat
            continue
        if not data or not str(mime or "").startswith("image/") or total + len(data) > TOTAL_BYTES:
            continue
        total += len(data)
        out.append({"type": "text", "text": f"#{m.id}{' (sent earlier)' if m.id in before else ''}"})
        out.append({"type": "image", "source": {"type": "base64", "media_type": mime,
                                               "data": base64.b64encode(data).decode("ascii")}})
    return out


def with_pictures(user_text, pictures):
    """The user turn: the text alone, or the text then the pictures."""
    if not pictures:
        return user_text
    return [{"type": "text", "text": user_text + "\n\nThe recruiter's pictures follow, each after its #id."},
            *pictures]
