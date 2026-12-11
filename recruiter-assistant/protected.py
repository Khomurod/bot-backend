"""Religion, national origin, race and skin colour never count. Pure.

The owner, 11 December 2026: a fitting driver was held for the owner only because the post said
"Muslim", and another because it said "NATIVE". The prompt says so; this is the code that makes
sure of it, whatever the model writes:

- a scan pick's red flags and "not in your rules" items that name one of these are dropped, so
  they can neither stop a pick nor hold it for the owner (decisions.finalize_scan);
- a message that names one is never sent by itself (guards.problems holds it).
"""
import re

# What a model might give as a reason about a driver. Colours count only as words about people.
_REASON = re.compile(
    r"\b(?:muslim|musulmon|islam\w*|christian\w*|jew|jewish|hindu\w*|buddhis\w*|catholic|orthodox|"
    r"religio\w*|church|mosque|halal|namaz|hijab|native|nationality|national\s+origin|ethnic\w*|"
    r"race|racial|black|white|african|asian|hispanic|latino|latina|arab|arabic|caucasian|"
    r"immigrant|oq|qora|tajik|uzbek|russian|mexican)\b",
    re.IGNORECASE,
)
# What an outgoing message may never talk about (no colours: "white trailer" is about a truck).
_MESSAGE = re.compile(
    r"\b(?:muslim|musulmon|islam\w*|christian\w*|jewish|hindu\w*|buddhis\w*|catholic|religio\w*|"
    r"nationality|national\s+origin|ethnic\w*|race|racial)\b",
    re.IGNORECASE,
)
# A legal question about the licence or the right to work is not origin: it stays (e.g. "Non-Domiciled").
_LEGAL = re.compile(r"domicil|visa|work\s*permit|green\s*card|\bead\b|legal\s+status|work\s+authori", re.IGNORECASE)
MESSAGE_PROBLEM = "mentions religion, national origin or race"


def is_protected_reason(text):
    text = str(text or "")
    return bool(_REASON.search(text)) and not _LEGAL.search(text)


def without_protected(items):
    """The reasons that do not name religion, national origin, race or skin colour."""
    return [i for i in items if not is_protected_reason(i)]


def message_mentions(text):
    return bool(_MESSAGE.search(str(text or "")))
