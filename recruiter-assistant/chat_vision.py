"""The pictures a recruiter sent, for the model to see with the conversation.

11 December 2026: the assistant could not see photos. A CDL, a medical card or a screenshot ("he
can't drive", "no report") came in, and it escalated, asked for the CDL again, or misread it; eight
drivers were posted to HIRING by hand in three days. The recruiter's new photos, image files and
link previews go to the model as image blocks, each after its "#id", in memory only (never written
to disk). What the model may do with them is in prompts.CHAT_JOB; what it may never write (date of
birth, licence number, address) is held back again by privacy.py.
"""
import base64

MAX_PICTURES = 4
MAX_BYTES = 3_000_000
TOTAL_BYTES = 8_000_000
PICTURE_LABELS = ("photo", "link photo")


def _picture(message):
    label = str(message.media or "")
    return label in PICTURE_LABELS or (label.startswith("document: ") and label.lower().endswith((".jpg", ".jpeg", ".png")))


async def blocks(reader, chat_id, new):
    """[text, image, text, image...] for the recruiter's newest pictures, or [] when there are none."""
    out, total = [], 0
    pictures = [m for m in new if not m.from_owner and _picture(m)][-MAX_PICTURES:]
    for m in pictures:
        try:
            data, mime = await reader.attachment(chat_id, m.id, MAX_BYTES)
        except Exception:  # noqa: BLE001 - a picture that cannot be read stays "[photo]" in the chat
            continue
        if not data or not str(mime or "").startswith("image/") or total + len(data) > TOTAL_BYTES:
            continue
        total += len(data)
        out.append({"type": "text", "text": f"#{m.id}"})
        out.append({"type": "image", "source": {"type": "base64", "media_type": mime,
                                               "data": base64.b64encode(data).decode("ascii")}})
    return out


def with_pictures(user_text, pictures):
    """The user turn: the text alone, or the text then the pictures."""
    if not pictures:
        return user_text
    return [{"type": "text", "text": user_text + "\n\nThe recruiter's new pictures follow, each after its #id."},
            *pictures]
