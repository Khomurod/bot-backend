"""Who a decision's extra actions may write to, checked in code and never left to the model. Pure.

- Words go to a chat the owner allowed. Words for HIRING wait for his ✅.
- A forward carries documents (a CDL), so it goes only to the owner's contacts, never to a recruiter and
  never into HIRING (its own preview does that), and only out of this chat or, for a standing order
  ("send his card to dispatch"), out of HIRING, which waits for ✅ too. 28 December 2026: a CDL forwarded
  out of HIRING into a recruiter's chat would have gone by itself, with no check on the way.

"@username" is resolved and checked again right before sending (outbox.py).
"""
import decisions

HIRING_HELD = "it touches HIRING: your ✅ first"


def may_forward(source, to, chat_id, *, contacts, hiring):
    return to in contacts - hiring and source in {int(chat_id)} | hiring


def _id(text):
    return int(text) if text.lstrip("-").isdigit() else None


def check(decision, chat_id, *, contacts, allowed, hiring):
    """The decision with contact names turned into chat ids, held or refused when a recipient is not allowed.

    contacts: the owner's [{name, chatId}]; allowed, hiring: sets of chat ids."""
    actions = decision.get("actions") or []
    if not actions:
        return decision
    names = {str(c.get("name", "")).strip().lower(): str(c.get("chatId")) for c in contacts}
    people = {i for i in map(_id, names.values()) if i is not None}
    refused, first = [], []
    for a in actions:
        to = a["to"] = names.get(a["to"].strip().lower(), a["to"].strip())
        target, by_name = _id(to), to.startswith("@")
        if a["type"] == "forward":
            a["from_chat"] = names.get(a["from_chat"].strip().lower(), a["from_chat"].strip())
            source = _id(a["from_chat"])
            if by_name:
                fits = source in {int(chat_id)} | hiring
            else:
                fits = may_forward(source, target, chat_id, contacts=people, hiring=hiring)
            if not fits:
                refused.append(f"forward from {a['from_chat']} to {to}")
            elif source in hiring:
                first = [HIRING_HELD]
        elif not by_name and target not in allowed | {int(chat_id)}:
            refused.append(to)
        elif target in hiring:
            first = [HIRING_HELD]
    if refused:
        held = decisions.ask_owner(
            f"Held back: it would write to a chat you have not allowed ({', '.join(refused[:3])}). {decision.get('reason', '')}".strip(),
            decision.get("messages"), actions)
        held["held_by"] = ["a chat you have not allowed"]
        return held
    return {**decision, "held_by": list(decision.get("held_by") or []) + first}
