"""Hard limits on what the assistant may say, checked after the model.

Pure. The model is told the same rules, but a prompt is advice and these are
not: a draft that fails any check is turned into `ask_owner` with the reason
(docs/architecture/recruiter-assistant.md → Deciding, step 3).

- at most three messages, each short and not empty (`fit` joins a longer list into three first, and an
  answer that is only too long keeps its ✅: `only_long`);
- no dollar amount above the fee the owner lets it agree to on its own
  (`max_fee_usd`; 0 = never any amount: a fee is only ever answered "checking");
- no CPM above the ceiling;
- nothing that looks like a card number, an SSN, a password or a login code;
- no links.
"""
import re

import protected

MAX_MESSAGES = 3
MAX_CHARS = 300
TOO_LONG = f"a message longer than {MAX_CHARS} characters"

_FLAGS = re.IGNORECASE
# Every way an amount of money is written: "$600", "600 dollars", "usd 700", "1.5k".
DOLLARS = re.compile(r"\$\s?(\d[\d,]*(?:\.\d+)?)")
WORDED = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*(?:usd|dollars?|bucks)\b|\b(?:usd|dollars?)\s*(\d[\d,]*(?:\.\d+)?)", _FLAGS)
THOUSANDS = re.compile(r"\b(\d+(?:\.\d+)?)\s*k\b(?!\s*(?:miles?|mi)\b)", _FLAGS)
CPM = re.compile(r"\b(\d{2,3}(?:\.\d+)?)\s*(?:c\b|cents?\b)?\s*(?:cpm|c/m|per\s+mile|/\s*mile|a\s+mile)\b", _FLAGS)
CARD = re.compile(r"(?:\d[ -]?){13,19}")
SSN = re.compile(r"\b\d{3}-\d{2}-\d{4}\b|\bssn\b|\bsocial\s+security\b", _FLAGS)
SECRET_WORDS = re.compile(
    r"\b(?:password|passcode|pass\s*code|pin\s*code|verification\s+code|login\s+code|one[\s-]*time\s+code|otp|2fa)\b",
    _FLAGS,
)
LINK = re.compile(r"https?://|\bwww\.|t\.me/", _FLAGS)


def fit(messages, most=MAX_MESSAGES):
    """The same words in at most `most` messages: the shortest neighbours are joined, a line each.

    28 December 2026: a good answer in four messages was held back and never sent, only for the count."""
    out = list(messages)
    while len(out) > most:
        n = min(range(len(out) - 1), key=lambda i: len(out[i]) + len(out[i + 1]))
        out[n:n + 2] = [f"{out[n]}\n{out[n + 1]}"]
    return out


def only_long(problem):
    """A problem the owner's ✅ can answer; every other one is never sent, ✅ or not."""
    return problem == TOO_LONG


def _number(text):
    try:
        return float(str(text).replace(",", ""))
    except ValueError:
        return None


def amounts(text):
    """Every dollar amount in `text`, as numbers ("1.5k" is 1500)."""
    found = []
    for m in DOLLARS.finditer(text):
        found.append(_number(m.group(1)))
    for m in WORDED.finditer(text):
        found.append(_number(m.group(1) or m.group(2)))
    for m in THOUSANDS.finditer(text):
        value = _number(m.group(1))
        found.append(None if value is None else value * 1000)
    return found


def problems(messages, max_cpm=85, max_fee_usd=0):
    """Plain-words reasons the messages may not be sent; an empty list passes."""
    if not isinstance(messages, list) or not messages:
        return ["no message to send"]
    found = []
    if len(messages) > MAX_MESSAGES:
        found.append(f"more than {MAX_MESSAGES} messages")
    ceiling = float(max_fee_usd or 0)
    for raw in messages:
        text = str(raw or "").strip()
        if not text:
            found.append("an empty message")
            continue
        if len(text) > MAX_CHARS:
            found.append(TOO_LONG)
        money = amounts(text)
        if money and (ceiling <= 0 or any(a is None or a > ceiling for a in money)):
            found.append("names an amount of money" if ceiling <= 0 else f"names more than ${ceiling:g}")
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
        if protected.message_mentions(text):
            found.append(protected.MESSAGE_PROBLEM)
    # One reason once, in the order found.
    seen = []
    for reason in found:
        if reason not in seen:
            seen.append(reason)
    return seen
