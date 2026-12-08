"""The model's answer: the only shapes it may take, and what is done with it.

Pure. The model must answer in one of two JSON shapes (structured output, so
the API itself enforces them) and choose ONE action from a closed list.
Anything else — text that is not JSON, an unknown action, a refusal, low
confidence, or a draft the guards hold — becomes `ask_owner`: the owner
answers, exactly as happens today.
"""
import json

import guards

ACTIONS = ("reply", "post_hiring", "ask_owner", "silent")
SENDING_ACTIONS = ("reply", "post_hiring")
MIN_CONFIDENCE = 70

CHAT_SCHEMA = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": list(ACTIONS)},
        "messages": {"type": "array", "items": {"type": "string"}},
        "reason": {"type": "string"},
        "confidence": {"type": "integer"},
    },
    "required": ["action", "messages", "reason", "confidence"],
    "additionalProperties": False,
}

SCAN_SCHEMA = {
    "type": "object",
    "properties": {
        "matches": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "message_id": {"type": "integer"},
                    "reason": {"type": "string"},
                    "messages": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["message_id", "reason", "messages"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["matches"],
    "additionalProperties": False,
}


class ParseError(ValueError):
    pass


def _load(text):
    try:
        data = json.loads(str(text or ""))
    except (TypeError, ValueError) as err:
        raise ParseError("the model did not answer in JSON") from err
    if not isinstance(data, dict):
        raise ParseError("the model's answer is not an object")
    return data


def _strings(value):
    if not isinstance(value, list):
        return []
    return [str(v).strip() for v in value if str(v or "").strip()]


def ask_owner(reason, messages=None):
    return {"action": "ask_owner", "messages": list(messages or []), "reason": reason, "held_by": []}


def finalize_chat(text, max_cpm=85, max_fee_usd=0):
    """The decision to record for a conversation, from the model's raw text."""
    try:
        data = _load(text)
    except ParseError as err:
        return ask_owner(f"Not sure what to do: {err}.")
    action = data.get("action")
    messages = _strings(data.get("messages"))
    reason = str(data.get("reason") or "").strip()[:500]
    if action not in ACTIONS:
        return ask_owner("Not sure what to do: the model chose no known action.", messages)
    try:
        confidence = int(data.get("confidence"))
    except (TypeError, ValueError):
        confidence = 0
    if action in SENDING_ACTIONS:
        held = guards.problems(messages, max_cpm=max_cpm, max_fee_usd=max_fee_usd)
        if held:
            decision = ask_owner(f"Held back: {'; '.join(held)}. {reason}".strip(), messages)
            decision["held_by"] = held
            return decision
        if confidence < MIN_CONFIDENCE:
            return ask_owner(f"Not sure enough ({confidence}%): {reason}".strip(), messages)
    return {"action": action, "messages": messages, "reason": reason, "held_by": []}


def finalize_scan(text, allowed_ids, max_cpm=85, max_fee_usd=0):
    """The posts worth writing to the recruiter about, each with its draft.

    A match on a post that was not in the batch is ignored: the model may only
    pick from what it was shown. A draft the guards hold stays a match, marked
    `ask_owner`, so the owner still hears about the driver.
    """
    data = _load(text)
    allowed = {int(i) for i in allowed_ids}
    out = []
    seen = set()
    for item in data.get("matches") or []:
        if not isinstance(item, dict):
            continue
        try:
            message_id = int(item.get("message_id"))
        except (TypeError, ValueError):
            continue
        if message_id not in allowed or message_id in seen:
            continue
        seen.add(message_id)
        messages = _strings(item.get("messages"))
        reason = str(item.get("reason") or "").strip()[:500]
        held = guards.problems(messages, max_cpm=max_cpm, max_fee_usd=max_fee_usd)
        if held:
            match = ask_owner(f"Held back: {'; '.join(held)}. {reason}".strip(), messages)
            match["held_by"] = held
        else:
            match = {"action": "reply", "messages": messages, "reason": reason, "held_by": []}
        match["message_id"] = message_id
        out.append(match)
    return out
