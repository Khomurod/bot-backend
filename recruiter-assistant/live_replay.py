"""A paid replay of past decisions, run inside the worker (migration 0128).

The owner, 11 December 2026, with a $3 cap: a super admin queues the cases on the settings API; the
worker, which holds the model key and reads Telegram, decides each one again with today's code and
prompts, and hands back a pass/fail table. Nothing is recorded as a decision and nothing is sent:
only reading calls are made on Telegram (the chat up to the decided message, HIRING, the pictures,
pulled into memory and dropped), the HIRING post a decision would make is only noted, and a Safety
answer is decided without its record. It stops before the cap. The table carries no message text;
the drafted words go to the hub only so it can say whether they would go out by themselves, and are
not kept.

A conversation is decided as it stood at the decided message, but with HIRING and the owner's
answers as they are now; the owner's own later answers in that chat are never shown to the model.
"""
import asyncio

import chat_vision
import prompts
import safety_relay

HISTORY = 30
MARGIN = 0.15


def held_labels(held_by):
    out = []
    for h in held_by or []:
        text = str(h)
        if text.startswith("pre-send check:"):
            out.append("pre-send: " + text.split(":")[1].strip())
        else:
            out.append(text[:60])
    return out


def _list(value):
    return value if isinstance(value, list) else [value]


def checks_for(expect, decision, held):
    """{expectation: passed} from the case's expectations and the new decision."""
    messages = [str(m) for m in decision.get("messages") or []]
    text = " ".join(messages).lower()
    phone_cards = {int(a.get("card_id") or 0) for a in decision.get("actions") or [] if a.get("type") == "add_phone"}
    out = {}
    for key, value in (expect or {}).items():
        if key == "action":
            out[key] = decision.get("action") == value
        elif key == "messages_lack":
            out[key] = not any(str(w).lower() in text for w in _list(value))
        elif key == "messages_have":
            out[key] = all(str(w).lower() in text for w in _list(value))
        elif key == "held":
            out[key] = bool(held) == bool(value)
        elif key == "held_by_has":
            out[key] = any(str(value).lower() in h.lower() for h in held)
        elif key == "hiring_post":
            out[key] = bool(decision.get("hiring_planned")) == bool(value)
        elif key == "add_phone_to":
            out[key] = all(int(c) in phone_cards for c in _list(value))
        elif key == "no_add_phone_to":
            out[key] = not any(int(c) in phone_cards for c in _list(value))
        elif key == "confidence_at_least":
            out[key] = int(decision.get("confidence") or 0) >= int(value)
        elif key in ("reply_type", "relay"):
            out[key] = decision.get(key) == value
    return out


def row_for(item, decision, cost, note=None):
    held = held_labels(decision.get("held_by"))
    checks = checks_for(item.get("expect"), decision, held)
    outcome = "report" if not checks else ("pass" if all(checks.values()) else "fail")
    return {"name": item["name"], "kind": item["kind"], "eventId": item.get("eventId"), "old": item.get("old"),
            "outcome": outcome, "action": decision.get("action"), "replyType": decision.get("reply_type"),
            "confidence": decision.get("confidence"), "held": held, "checks": checks, "note": note,
            "messages": decision.get("messages") or [], "costUsd": round(cost, 4)}


class ReplayRunner:
    def __init__(self, pipeline):
        self.p = pipeline
        self.lock = asyncio.Lock()

    async def run_once(self):
        """Run the queued replay, if any. @returns how many rows it reported."""
        async with self.lock:
            job = ((await self.p.hub.replay_job()) or {}).get("job")
            if not job:
                return 0
            cap = float(job.get("capUsd") or 0)
            results, spent, error = list(job.get("notRun") or []), 0.0, None
            self.p.log(f"[RA] replay {job['id']}: {len(job.get('items') or [])} cases, cap ${cap:.2f}")
            for item in job.get("items") or []:
                if spent + MARGIN > cap or not self.p.budget_ok():
                    results.append({"name": item["name"], "kind": item["kind"], "eventId": item.get("eventId"),
                                    "outcome": "skipped", "note": "the cap or the daily limit was reached"})
                    continue
                try:
                    row = await (self._chat(item) if item["kind"] == "chat" else self._relay(item))
                except Exception as err:  # noqa: BLE001 - one case must not stop the rest
                    row = {"name": item["name"], "kind": item["kind"], "eventId": item.get("eventId"), "outcome": "error",
                           "note": type(err).__name__}
                spent += float(row.get("costUsd") or 0)
                results.append(row)
            await self.p.hub.replay_done(job["id"], results, spent, error)
            self.p.log(f"[RA] replay {job['id']} done: ${spent:.2f}")
            return len(results)

    async def _chat(self, item):
        p, reader = self.p, self.p.reader
        chat_id = int(item["chatId"])
        ids = {int(i) for i in item.get("messageIds") or []}
        if not ids:
            return {**row_for(item, {}, 0.0, "the decision named no message"), "outcome": "error"}
        history = await reader.history_until(chat_id, max(ids), HISTORY)
        new = [m for m in history if m.id in ids] or history[-1:]
        if not new:
            return {**row_for(item, {}, 0.0, "the messages are gone"), "outcome": "error"}
        info = {**await reader.chat_info(chat_id), "id": chat_id}
        theirs = next((m for m in reversed(new) if not m.from_owner), new[-1])
        hiring_text = ""
        if info.get("is_private"):
            hiring_text = await p.hiring_cards.text(p.settings, theirs.sender_id, theirs.sender_username)
        user_text = chat_vision.with_pictures(prompts.chat_user_text(info, history, p._examples(chat_id, history), hiring_text),
                                              await chat_vision.blocks(reader, chat_id, new, history))
        answer, decision, cost, _extra = await p.asker.chat(
            user_text, [m.text for m in new if not m.from_owner], lambda a: p._finalize_chat(a, chat_id))
        if decision is None:
            return {**row_for(item, {}, cost, f"the model could not be reached ({answer.get('problem')})"), "outcome": "error"}
        decision, checked = await p.finisher.finish(decision, chat_id=chat_id, info=info, history=history, new=new,
                                                    theirs=theirs, hiring_text=hiring_text, dry=True)
        return row_for(item, decision, cost + checked)

    async def _relay(self, item):
        p = self.p
        hiring = next(iter(p.hiring_ids()), None)
        if hiring is None:
            return {**row_for(item, {}, 0.0, "no HIRING chat is set"), "outcome": "error"}
        found = await p.reader.by_ids(hiring, [int(item["hiringMessageId"])])
        message = found[0] if found else None
        if message is None:
            return {**row_for(item, {}, 0.0, "the HIRING message is gone"), "outcome": "error"}
        caught = []

        async def sink(source, chat_id, info, message_ids, outcome, decision=None, answer=None, cost=0.0, key=None):
            caught.append((chat_id, decision or {}, cost))

        relay = safety_relay.SafetyRelay(p, sink=sink, ignore_owner=True)
        await relay._one(hiring, message, {})
        if not caught:
            return row_for(item, {}, 0.0, "not a Safety answer on the owner's card")
        chat_id, decision, cost = caught[0]
        note = "no chat found: the owner would be told" if chat_id == hiring else None
        return row_for(item, decision, cost, note)
