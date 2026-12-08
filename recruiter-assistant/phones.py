"""A driver's phone that the recruiter sends after the driver was posted to HIRING.

docs/architecture/recruiter-assistant.md → Adding a phone to a HIRING card.
The owner, 8 December 2026: "when the recruiter sends the driver's phone
number later, edit the driver's card in hiring and add the number".

The model only says "this is the phone of driver X" (decisions.py,
`driver_phone`). Everything else is code, and refuses rather than guesses:

- the number must be a US number; it is written "(313) 555-0142", on its own
  line right after the driver's name, the way HIRING cards carry it;
- the card is the OWNER's own post in the HIRING chat set on the page, in the
  HIRING card shape ("Company driver - ..."), whose "3rd party's referral" link
  points to this recruiter, and which has no phone yet. One such card is used
  as it is; several are told apart by the driver's name; none, or still
  several, goes to the owner instead;
- at sending, the card is read again: if it changed, has a phone already, or is
  not the owner's, nothing is edited. No other text of the card ever changes.
"""
import html
import re

DIGITS = re.compile(r"\D")
PHONE_LINE = re.compile(r"\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b")
CARD_START = "Company driver"
SEARCH = "Company driver"
SEARCH_LIMIT = 60


def normalize(text):
    """A US phone as "(AAA) EEE-NNNN", or None."""
    digits = DIGITS.sub("", str(text or ""))
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    if len(digits) != 10 or digits[0] in "01" or digits[3] in "01":
        return None
    return f"({digits[:3]}) {digits[3:6]}-{digits[6:]}"


def _name_index(lines):
    """The driver's name: the first non-empty line after the card's first line."""
    return next((i for i in range(1, len(lines)) if lines[i].strip()), None)


def is_card(text):
    lines = str(text or "").split("\n")
    return bool(lines) and lines[0].startswith(CARD_START) and "3rd party's referral" in str(text) \
        and _name_index(lines) is not None


def has_phone(text):
    return any(PHONE_LINE.search(line) for line in str(text or "").split("\n")[1:])


def refers_to(links, recruiter_id, username):
    for link in links or ():
        lowered = str(link).lower().rstrip("/")
        if recruiter_id and lowered == f"tg://user?id={int(recruiter_id)}":
            return True
        if username and re.fullmatch(rf"(https?://)?t\.me/{re.escape(username.lower())}", lowered):
            return True
    return False


def card_name(text):
    lines = str(text or "").split("\n")
    index = _name_index(lines)
    return lines[index].strip() if index is not None else ""


def pick_card(posts, recruiter_id, username, driver):
    """@returns (the card, the candidates): the card only when exactly one fits."""
    candidates = [m for m in posts if m.from_owner and is_card(m.text) and not has_phone(m.text)
                  and refers_to(getattr(m, "links", ()), recruiter_id, username)]
    if len(candidates) == 1:
        return candidates[0], candidates
    wanted = {w for w in re.findall(r"[A-Za-z']+", str(driver or "").upper()) if len(w) > 1}
    if wanted:
        named = [m for m in candidates if wanted <= set(re.findall(r"[A-Za-z']+", card_name(m.text).upper()))]
        if len(named) == 1:
            return named[0], candidates
    return None, candidates


def with_phone_html(plain, html_text, phone):
    """The card's HTML with the phone line after the name, or None when the card is not as expected."""
    if not is_card(plain) or has_phone(plain) or not normalize(phone):
        return None
    lines, html_lines = plain.split("\n"), html_text.split("\n")
    index = _name_index(lines)
    if len(lines) != len(html_lines) or html.unescape(html_lines[index]) != lines[index]:
        return None
    return "\n".join(html_lines[: index + 1] + [normalize(phone)] + html_lines[index + 1:])


def ask(decision, reason):
    """The phone goes to the owner instead (the rest of the decision kept as a suggestion).

    `always_tell`: never folded into an earlier "Needs you" about the same chat (the hub folds
    repeats within 15 minutes), so a phone that was not added is always told.
    """
    return {"action": "ask_owner", "messages": list(decision.get("messages") or []),
            "actions": list(decision.get("actions") or []), "reason": reason, "held_by": [], "always_tell": True}


async def attach(decision, *, reader, settings, recruiter_id, username):
    """Turn the model's `driver_phone` into an action that edits the one matching card."""
    found = decision.pop("driver_phone", None)
    if not found or decision.get("action") == "ask_owner":
        return decision
    phone, driver = found.get("phone"), found.get("driver") or ""
    if not phone:
        return ask(decision, f"The recruiter sent a phone for {driver or 'a driver'} that is not a US number. "
                             f"{decision.get('reason') or ''}".strip())
    hiring = settings.get("hiringChatId")
    if not hiring:
        return ask(decision, f"The recruiter sent {driver or 'the driver'}'s phone {phone}, but no HIRING chat is set "
                             "on the settings page, so the card was not found.")
    try:
        posts = await reader.search(int(hiring), SEARCH, SEARCH_LIMIT)
    except Exception as err:  # noqa: BLE001 - not finding the card is asked, never guessed
        return ask(decision, f"The recruiter sent {driver or 'the driver'}'s phone {phone}; HIRING could not be read "
                             f"({type(err).__name__}).")
    card, candidates = pick_card(posts, recruiter_id, username, driver)
    if card is None:
        names = ", ".join(card_name(m.text) for m in candidates[:5]) or "none without a phone"
        return ask(decision, f"The recruiter sent {driver or 'a driver'}'s phone {phone}, but I could not tell which "
                             f"of this recruiter's HIRING cards it belongs to (cards: {names}). Add it yourself.")
    action = {"type": "add_phone", "to": str(int(hiring)), "card_id": int(card.id), "phone": phone,
              "driver": card_name(card.text)[:90]}
    decision["actions"] = list(decision.get("actions") or []) + [action]
    return decision
