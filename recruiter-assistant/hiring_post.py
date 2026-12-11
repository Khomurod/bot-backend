"""A HIRING post ready for the owner's ✅: built by hiring.py from a proposal, with small pictures.

Shared by the owner's command (tasks.py) and, since 11 December 2026, a conversation whose
recruiter sent the driver's documents (pipeline.py; eight drivers had been posted by hand in
three days). Nothing here posts anything: the event goes to the hub, which shows the owner the
preview with ✅, and the outbox posts only after it. The thumbnails pass through memory only.
"""
import base64
import uuid

import hiring

PREVIEW_BYTES = 80_000
PREVIEW_TOTAL = 600_000


async def build(reader, settings, plan, source_id, recruiter_id):
    """(post, source chat) from a proposal; hiring.Refused says why not, in words."""
    if not settings.get("hiringChatId"):
        raise hiring.Refused("no HIRING chat is set on the settings page")
    ids = [int(i) for i in plan.get("message_ids") or []][: hiring.MAX_ITEMS + 1]
    messages = await reader.by_ids(source_id, ids) if ids else []
    person = await reader.person(recruiter_id)
    source = await reader.chat_brief(source_id)
    destination = await reader.chat_brief(int(settings["hiringChatId"]))
    post = hiring.build(plan, messages=messages, person=person, source=source, destination=destination,
                        settings=settings)
    return post, source


async def previews(reader, chat_id, ids):
    out, total = [], 0
    for message_id in ids:
        try:
            data = await reader.thumbnail(chat_id, message_id, PREVIEW_BYTES)
        except Exception:  # noqa: BLE001 - a missing picture leaves the number in the preview
            data = None
        if data and total + len(data) <= PREVIEW_TOTAL:
            total += len(data)
            out.append({"messageId": int(message_id), "jpeg": base64.b64encode(data).decode("ascii")})
    return out


async def event(reader, post, source, *, source_kind, command, reason, model, cost):
    """The event that shows the owner the preview (never sent by itself: hub sendPlan)."""
    ids = [i for g in post["groups"] for i in g]
    return {
        "eventKey": uuid.uuid4().hex, "source": source_kind, "chatId": str(source["id"]),
        "chatTitle": source.get("title"), "messageIds": [str(i) for i in ids],
        "outcome": "decided", "action": "post_hiring",
        "draft": {"hiring": post, "command": str(command)[:500]},
        "reason": str(reason or "")[:500], "model": model, "costUsd": round(cost, 5),
        "previews": await previews(reader, int(source["id"]), ids),
    }
