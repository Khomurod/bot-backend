"""What a CDL says that is never kept: dates of birth, licence numbers, SSNs, addresses. Pure.

docs/architecture/hiring-cdl-reading.md: no CDL value is stored in Wenze, logged or put in a
notice. Since 11 December 2026 the model sees the recruiter's CDL photos (chat_vision.py). It is
told never to write those values; this takes them out of the decision's reason again before it
is recorded (the reason is stored and shown in the owner's notice). Messages to recruiters are
held by guards.py when they carry such numbers.
"""
import re

_DATE = re.compile(r"\b(?:\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}|(?:19|20)\d{2}[/.-]\d{1,2}[/.-]\d{1,2})\b")
_DOB = re.compile(r"\b(?:DOB|D\.O\.B\.?|date of birth|born)\s*[:\-]?\s*[^,;.\n]{0,25}", re.IGNORECASE)
_LICENCE = re.compile(r"\b(?:DL|CDL|licen[cs]e)\s*(?:no\.?|number|#)\s*[:\-]?\s*[A-Z0-9-]{4,}\b", re.IGNORECASE)
# "#1191541" is a message reference the owner needs in the notice, not an id from a CDL: kept.
_LONG_ID = re.compile(r"(?<![#\w])(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{6,}\b")
# A Social Security number, also written with spaces (an SSN with dashes is a long id below too).
_SSN = re.compile(r"\b\d{3}[ -]\d{2}[ -]\d{4}\b")
_ADDRESS = re.compile(r"\b\d{2,6}\s+(?:[A-Z][a-z]+\s){1,3}(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Ct|Way)\b\.?")
HIDDEN = "[hidden]"


def scrub(text):
    """The text without dates of birth, licence numbers, SSNs, other long ids, full dates or street addresses."""
    out = str(text or "")
    for pattern in (_DOB, _LICENCE, _SSN, _ADDRESS, _DATE, _LONG_ID):
        out = pattern.sub(HIDDEN, out)
    return out


def scrub_decision(decision):
    """The decision with its reason scrubbed (its messages are checked by guards.py)."""
    if decision.get("reason"):
        return {**decision, "reason": scrub(decision["reason"])}
    return decision
