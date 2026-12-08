"""Hard limits on what the assistant may say, checked after the model.

Pure. The model is told the same rules, but a prompt is advice and these are
not: a draft that fails any check is turned into `ask_owner` with the reason
(docs/architecture/recruiter-assistant.md → Deciding, step 3).

- at most three messages, each short and not empty;
- no dollar amount at all: a recruiter's fee is only ever answered "checking",
  and money is the owner's alone;
- no CPM above the ceiling;
- nothing that looks like a card number, an SSN, a password or a login code;
- no links.
"""
import re

MAX_MESSAGES = 3
MAX_CHARS = 300

_FLAGS = re.IGNORECASE
MONEY = re.compile(
    r"\$\s?\d|\d[\d,.]*\s*(?:usd|dollars?|bucks)\b|\b(?:usd|dollars?)\s*\d"
    r"|\b\d+(?:\.\d+)?\s*k\b(?!\s*(?:miles?|mi)\b)",
    _FLAGS,
)
CPM = re.compile(r"\b(\d{2,3}(?:\.\d+)?)\s*(?:c\b|cents?\b)?\s*(?:cpm|c/m|per\s+mile|/\s*mile|a\s+mile)\b", _FLAGS)
CARD = re.compile(r"(?:\d[ -]?){13,19}")
SSN = re.compile(r"\b\d{3}-\d{2}-\d{4}\b|\bssn\b|\bsocial\s+security\b", _FLAGS)
SECRET_WORDS = re.compile(
    r"\b(?:password|passcode|pass\s*code|pin\s*code|verification\s+code|login\s+code|one[\s-]*time\s+code|otp|2fa)\b",
    _FLAGS,
)
LINK = re.compile(r"https?://|\bwww\.|t\.me/", _FLAGS)


def problems(messages, max_cpm=85):
    """Plain-words reasons the messages may not be sent; an empty list passes."""
    if not isinstance(messages, list) or not messages:
        return ["no message to send"]
    found = []
    if len(messages) > MAX_MESSAGES:
        found.append(f"more than {MAX_MESSAGES} messages")
    for raw in messages:
        text = str(raw or "").strip()
        if not text:
            found.append("an empty message")
            continue
        if len(text) > MAX_CHARS:
            found.append(f"a message longer than {MAX_CHARS} characters")
        if MONEY.search(text):
            found.append("names an amount of money")
        for m in CPM.finditer(text):
            if float(m.group(1)) > float(max_cpm):
                found.append(f"offers more than {int(max_cpm)} CPM")
                break
        if CARD.search(text):
            found.append("looks like a card or account number")
        if SSN.search(text):
            found.append("mentions an SSN")
        if SECRET_WORDS.search(text):
            found.append("mentions a password or code")
        if LINK.search(text):
            found.append("contains a link")
    # One reason once, in the order found.
    seen = []
    for reason in found:
        if reason not in seen:
            seen.append(reason)
    return seen
