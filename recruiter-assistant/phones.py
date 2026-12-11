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
from datetime import datetime, timedelta, timezone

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


def _words(text):
    return {w for w in re.findall(r"[A-Za-z']+", str(text or "").upper()) if len(w) > 1}


RECENT = timedelta(days=3)


def pick_card(posts, recruiter_id, username, driver, statuses=None, now=None):
    """@returns (the card, the candidates, already): the card to add the phone to only when the driver's
    NAME from the recruiter's message matches this recruiter's card (the newest such card); `already` is
    that card when it has a phone already (then nothing is done).

    9 December 2026: with one card of this recruiter left without a phone, the phone went to ANOTHER
    driver's card (the right one had its phone added by hand). A card is never picked without the name.
    """
    mine = [m for m in posts if m.from_owner and is_card(m.text)
            and refers_to(getattr(m, "links", ()), recruiter_id, username)]
    wanted = _words(driver)
    if not wanted:
        # 11 December 2026: "<phone> From Leo" named no driver; the recruiter had one fresh card waiting.
        # Only then: exactly one card of this recruiter from the last 3 days, without a phone, not declined.
        now = now or datetime.now(timezone.utc)
        fresh = [m for m in mine if not has_phone(m.text) and m.date and now - m.date <= RECENT
                 and (statuses or {}).get(m.id) != "Safety #NotApproved"]
        if len(fresh) == 1:
            return fresh[0], fresh, None
        return None, [m for m in mine if not has_phone(m.text)], None
    named = sorted((m for m in mine if wanted and wanted <= _words(card_name(m.text))), key=lambda m: m.id, reverse=True)
    if not named:
        return None, [m for m in mine if not has_phone(m.text)], None
    if has_phone(named[0].text):
        return None, named, named[0]
    return named[0], named, None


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


def _in_new(phone, new_texts):
    digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    return bool(digits) and any(digits in "".join(ch for ch in str(t or "") if ch.isdigit()) for t in new_texts)


async def attach(decision, *, reader, settings, recruiter_id, username, new_texts=None, statuses=None):
    """Turn the model's `driver_phone` into an action that edits the one matching card.

    Only a phone in the recruiter's NEW messages counts (9 December 2026: one phone, said once, was
    proposed again with every later message of the chat, five times).
    """
    found = decision.pop("driver_phone", None)
    if not found or decision.get("action") == "ask_owner":
        return decision
    phone, driver = found.get("phone"), found.get("driver") or ""
    if new_texts is not None and phone and not _in_new(phone, new_texts):
        return decision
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
    card, candidates, already = pick_card(posts, recruiter_id, username, driver, statuses)
    if already is not None:
        return decision  # the driver's card has a phone already: nothing to add
    if card is None:
        names = ", ".join(card_name(m.text) for m in candidates[:5]) or "none without a phone"
        return ask(decision, f"The recruiter sent {driver or 'a driver'}'s phone {phone}, but I could not tell which "
                             f"of this recruiter's HIRING cards it belongs to (cards: {names}). Add it yourself.")
    action = {"type": "add_phone", "to": str(int(hiring)), "card_id": int(card.id), "phone": phone,
              "driver": card_name(card.text)[:90]}
    decision["actions"] = list(decision.get("actions") or []) + [action]
    return decision
