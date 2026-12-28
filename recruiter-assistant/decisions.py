"""The model's answer: the only shapes it may take, and what is done with it.

Pure. The model must answer in one of two JSON shapes (structured output, so
the API itself enforces them) and choose ONE action from a closed list.
Anything else (text that is not JSON, an unknown action, a refusal, or a
draft the guards refuse) becomes `ask_owner`: the owner answers himself.

28 December 2026: a draft the model was not sure of, or suggested with its own
question, was shown as "Needs you" with no way to send it (22 of 82 in two
weeks). Now it stays a draft with `held_by`, so it waits for the owner's ✅
like any other; only what the guards refuse has no button.
"""
import json

import guards
import phones
import protected

# A driver goes to HIRING only through "hiring_post" (a preview with ✅). The older action "post_hiring" was
# always blocked as "no message to send" (28 December 2026), so the model no longer has it.
ACTIONS = ("reply", "ask_owner", "silent")
ASKS = "it asks for your word: ✅ sends it as written"
MIN_CONFIDENCE = 70
# The same closed list as lib/recruiterAssistant/trust.js.
REPLY_TYPES = ("price_question", "acknowledge", "checking", "truck_year", "documents_request",
               "money", "terms", "decline", "hiring", "other")

MAX_EXTRA_ACTIONS = 5
MAX_FORWARD_IDS = 20
MAX_FLAGS = 5

# Stage C: what the owner's standing orders may make it do besides answering in
# the chat: send messages to another allowed chat, or forward messages from a
# chat it reads to an allowed chat. Who is allowed is checked in code
# (pipeline.py, outbox.py), never left to the model.
EXTRA_ACTION_SCHEMA = {
    "type": "object",
    "properties": {
        "type": {"type": "string", "enum": ["send", "forward"]},
        "to": {"type": "string"},
        "messages": {"type": "array", "items": {"type": "string"}},
        "from_chat": {"type": "string"},
        "message_ids": {"type": "array", "items": {"type": "integer"}},
    },
    "required": ["type", "to", "messages", "from_chat", "message_ids"],
    "additionalProperties": False,
}

CHAT_SCHEMA = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": list(ACTIONS)},
        "messages": {"type": "array", "items": {"type": "string"}},
        "actions": {"type": "array", "items": EXTRA_ACTION_SCHEMA},
        "reason": {"type": "string"},
        "confidence": {"type": "integer"},
        # Migration 0127: what the messages are; the hub lets the simple ones go at a lower certainty.
        "reply_type": {"type": "string", "enum": list(REPLY_TYPES)},
        # The driver's phone, when the recruiter sends it after the driver was posted to HIRING (phones.py).
        "driver_phone": {
            "type": "object",
            "properties": {"phone": {"type": "string"}, "driver": {"type": "string"}},
            "required": ["phone", "driver"],
            "additionalProperties": False,
        },
        # The driver's documents arrived and he fits: the program builds the HIRING post (hiring_post.py, a preview
        # with the owner's ✅); documents that arrive later for a driver already posted go under his post.
        "hiring_post": {
            "type": "object",
            "properties": {
                "post": {"type": "boolean"}, "last_name": {"type": "string"}, "first_name": {"type": "string"},
                "birth_year": {"type": "integer"}, "years_of_experience": {"type": "number"},
                "cpm": {"type": "integer"}, "percent": {"type": "integer"},
                "message_ids": {"type": "array", "items": {"type": "integer"}},
            },
            "required": ["post", "last_name", "first_name", "birth_year", "years_of_experience", "cpm", "percent",
                         "message_ids"],
            "additionalProperties": False,
        },
        "hiring_docs": {
            "type": "object",
            "properties": {"driver": {"type": "string"}, "message_ids": {"type": "array", "items": {"type": "integer"}}},
            "required": ["driver", "message_ids"],
            "additionalProperties": False,
        },
    },
    "required": ["action", "messages", "actions", "reason", "confidence", "reply_type", "driver_phone", "hiring_post",
                 "hiring_docs"],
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
                    "driver": {"type": "string"},
                    "reason": {"type": "string"},
                    "messages": {"type": "array", "items": {"type": "string"}},
                    "confidence": {"type": "integer"},
                    # A stop the owner's rules name, in the post or the message it replies to: never offered.
                    "red_flags": {"type": "array", "items": {"type": "string"}},
                    # What the post says that the owner's rules do not cover: offered with ✅, never sent by itself.
                    "outside_rules": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["message_id", "driver", "reason", "messages", "confidence", "red_flags", "outside_rules"],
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


def ask_owner(reason, messages=None, actions=None):
    return {"action": "ask_owner", "messages": list(messages or []), "actions": list(actions or []),
            "reason": reason, "held_by": []}


def _extra_actions(raw):
    """The model's extra actions, shaped; anything malformed is dropped with a word."""
    out, problems = [], []
    for item in (raw if isinstance(raw, list) else [])[:MAX_EXTRA_ACTIONS + 1]:
        if not isinstance(item, dict) or item.get("type") not in ("send", "forward"):
            problems.append("an action of unknown kind")
            continue
        to = str(item.get("to") or "").strip()[:64]
        if not to:
            problems.append("an action without a recipient")
            continue
        if item["type"] == "send":
            messages = guards.fit(_strings(item.get("messages")))
            if not messages:
                problems.append("a send with no message")
                continue
            out.append({"type": "send", "to": to, "messages": messages})
        else:
            ids = []
            for i in item.get("message_ids") or []:
                try:
                    ids.append(int(i))
                except (TypeError, ValueError):
                    pass
            ids = [i for i in ids if i > 0][:MAX_FORWARD_IDS]
            source = str(item.get("from_chat") or "").strip()[:64]
            if not ids or not source:
                problems.append("a forward without its messages")
                continue
            out.append({"type": "forward", "to": to, "from_chat": source, "message_ids": ids})
    if len(out) > MAX_EXTRA_ACTIONS:
        problems.append(f"more than {MAX_EXTRA_ACTIONS} actions")
        out = out[:MAX_EXTRA_ACTIONS]
    return out, problems


def _confidence(item):
    try:
        return max(0, min(100, int(item.get("confidence"))))
    except (TypeError, ValueError):
        return 0


HIRING_FIELDS = ("last_name", "first_name", "birth_year", "years_of_experience", "cpm", "percent", "message_ids")


def finalize_chat(text, max_cpm=85, max_fee_usd=0):
    """The decision to record for a conversation, from the model's raw text, with the HIRING post or the
    later documents it proposes (never recorded as they are: pipeline.py hands them to hiring_post.py)."""
    decision = _finalize_chat(text, max_cpm, max_fee_usd)
    try:
        data = _load(text)
    except ParseError:
        return decision
    plan = data.get("hiring_post") if isinstance(data.get("hiring_post"), dict) else {}
    if plan.get("post") is True and plan.get("message_ids"):
        decision["hiring_post"] = {k: plan.get(k) for k in HIRING_FIELDS}
    docs = data.get("hiring_docs") if isinstance(data.get("hiring_docs"), dict) else {}
    ids = [i for i in (docs.get("message_ids") or []) if isinstance(i, int) and i > 0][:10]
    if ids and str(docs.get("driver") or "").strip():
        decision["hiring_docs"] = {"driver": str(docs["driver"]).strip()[:90], "message_ids": ids}
    return decision


def _finalize_chat(text, max_cpm=85, max_fee_usd=0):
    try:
        data = _load(text)
    except ParseError as err:
        return ask_owner(f"Not sure what to do: {err}.")
    action = data.get("action")
    messages = guards.fit(_strings(data.get("messages")))
    reason = str(data.get("reason") or "").strip()[:500]
    extra, extra_problems = _extra_actions(data.get("actions"))
    if action not in ACTIONS:
        return ask_owner("Not sure what to do: the model chose no known action.", messages, extra)
    try:
        confidence = int(data.get("confidence"))
    except (TypeError, ValueError):
        confidence = 0
    held = list(extra_problems)
    if action == "reply" or (action == "ask_owner" and messages):
        held += guards.problems(messages, max_cpm=max_cpm, max_fee_usd=max_fee_usd)
    for a in extra:
        if a["type"] == "send":
            held += guards.problems(a["messages"], max_cpm=max_cpm, max_fee_usd=max_fee_usd)
    held = list(dict.fromkeys(held))
    if any(not guards.only_long(h) for h in held):
        decision = ask_owner(f"Held back: {'; '.join(held)}. {reason}".strip(), messages, extra)
        decision["held_by"] = held
        return decision
    if action == "ask_owner" and (messages or extra):
        action = "reply" if messages else "silent"
        held.append(ASKS)
    elif (action == "reply" or extra) and confidence < MIN_CONFIDENCE:
        held.append(f"not sure enough ({max(0, confidence)}%)")
    # The hub sends by itself in mode "auto" only what is sure enough (the owner's setting).
    decision = {"action": action, "messages": messages, "actions": extra, "reason": reason, "held_by": held,
                "confidence": max(0, min(100, confidence))}
    # A draft it was not sure of says nothing about how far its simple replies can be trusted (trust.js).
    if data.get("reply_type") in REPLY_TYPES and not held:
        decision["reply_type"] = data["reply_type"]
    raw = data.get("driver_phone") if isinstance(data.get("driver_phone"), dict) else {}
    if str(raw.get("phone") or "").strip():
        # pipeline.py turns it into an edit of that driver's HIRING card (phones.attach); None = not a US number.
        decision["driver_phone"] = {"phone": phones.normalize(raw.get("phone")),
                                    "driver": str(raw.get("driver") or "").strip()[:90]}
    return decision


def finalize_scan(text, allowed_ids, max_cpm=85, max_fee_usd=0):
    """The posts worth writing to the recruiter about, each with its draft.

    A match on a post that was not in the batch is ignored: the model may only
    pick from what it was shown. A draft the guards hold stays a match, marked
    `ask_owner`, so the owner still hears about the driver. A match with a red
    flag is marked `stopped` and one under MIN_CONFIDENCE `unsure`: the pipeline
    counts both and offers neither. What the owner's rules do not cover is held
    (`held_by`), so it waits for the owner's ✅ in every mode.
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
        messages = guards.fit(_strings(item.get("messages")))
        reason = str(item.get("reason") or "").strip()[:500]
        # Religion, national origin, race and skin colour never count (protected.py, 11 December 2026).
        outside = [o[:100] for o in protected.without_protected(_strings(item.get("outside_rules")))[:MAX_FLAGS]]
        held = guards.problems(messages, max_cpm=max_cpm, max_fee_usd=max_fee_usd)
        if held:
            match = ask_owner(f"Held back: {'; '.join(held)}. {reason}".strip(), messages)
            match["held_by"] = held
        else:
            match = {"action": "reply", "messages": messages, "reason": reason, "held_by": [],
                     "confidence": _confidence(item)}
            if outside:
                # 8 December 2026 (a condition the rules never mention was scored as fine): what the
                # owner's rules do not cover is the owner's call. Held, so it waits for ✅ even in "auto".
                match["held_by"] = [f"not in your rules: {o}" for o in outside]
            elif match["confidence"] < MIN_CONFIDENCE:
                # Not offered to the owner (8 December 2026: openings at 30% and 55% were offered):
                # under MIN_CONFIDENCE a post is counted, not written to.
                match["unsure"] = True
        flags = [f[:100] for f in protected.without_protected(_strings(item.get("red_flags")))[:MAX_FLAGS]]
        if flags:
            # A stop in the post or in the message it replies to (8 December 2026: a bad record admitted
            # in the replied message): never offered, whatever the confidence.
            match["stopped"] = flags
        driver = str(item.get("driver") or "").strip()[:90]
        if driver:
            match["driver"] = driver
        match["message_id"] = message_id
        out.append(match)
    return out
