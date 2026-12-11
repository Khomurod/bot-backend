"""A bare "yes" or "no" to a question asked in the negative is ambiguous. Pure.

11 December 2026: the owner asked "85ga yo deyaptimi?" (is he saying no to 85?), the recruiter
answered "Не", and the draft acted on it as a refusal ("no go") for an approved driver. Such an
answer is never acted on: the draft must be one short clarifying question, or the owner decides.
"""
import re

_BARE = {
    "yes", "yeah", "yea", "yep", "yup", "no", "nope", "nah", "ok", "okay", "ha", "xa", "yo'q", "yoq", "yo",
    "да", "нет", "не", "ага", "неа",
}
# A negative question: the owner's last words before the answer, asking with a "no" in them.
_NEGATIVE = re.compile(r"(?:\byo'?q\b|\byo\b|\bnot\b|\bno\b|n't\b|\bне\b|\bнет\b|\bemas\b|\bkerakmas\b)", re.IGNORECASE)
_WORD = re.compile(r"[\w']+", re.UNICODE)
REASON = ("The recruiter answered a bare yes or no to a question asked in the negative, which can mean "
          "either: ask them which they mean, do not act on it.")


def _bare(text):
    words = [w.lower() for w in _WORD.findall(str(text or ""))]
    return 0 < len(words) <= 2 and all(w in _BARE or w in ("bro", "sir") for w in words) and words[0] in _BARE


def ambiguous(history, new):
    """Whether the recruiter's new words are a bare yes/no answering the owner's negative question."""
    theirs = [m for m in new if not m.from_owner and str(m.text or "").strip()]
    if len(theirs) != 1 or not _bare(theirs[0].text):
        return False
    first_new = min(m.id for m in new)
    asked = [m for m in history if m.from_owner and m.id < first_new and str(m.text or "").strip()]
    if not asked:
        return False
    question = asked[-1].text
    return "?" in question and bool(_NEGATIVE.search(question))


def check(decision, history, new):
    """The decision, unless it acts on an ambiguous yes/no: then only a clarifying question may stand."""
    if not ambiguous(history, new) or decision.get("action") == "ask_owner":
        return decision
    messages = list(decision.get("messages") or [])
    clarifies = decision.get("action") == "reply" and messages and all("?" in m for m in messages) and len(messages) == 1
    if clarifies and not decision.get("actions"):
        return decision
    return {"action": "ask_owner", "messages": messages, "actions": [], "reason": f"{REASON} {decision.get('reason') or ''}".strip(),
            "held_by": []}
