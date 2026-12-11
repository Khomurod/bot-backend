"""The weekly digest (migration 0127): what the owner did three or more times this week.

The hub says when it is due (once a week, from 9:00 Monday in the owner's time zone) and hands over
the week's corrections (the owner answered differently from the app's draft) and his answers. One
model call names the patterns seen at least three times, each with a standing order in the owner's
words; the hub checks them and shows each in the Wenze bot as a proposal with ✅ (digest.js). Nothing
is applied by itself. About $0.03-0.05 a week (Sonnet, a few hundred short pairs).
"""
import json

import pricing
import prompts

MODEL = "claude-sonnet-5-5"
MAX_ITEMS = 200
JOB = """You help the HR manager of a US trucking company see his own habits with third-party recruiters.
Below are this week's CORRECTIONS (the assistant drafted one answer, he wrote another) and his
ANSWERS (what a recruiter wrote and what he answered). Find what he did the same way at least three
times that the assistant should do too, for example "asks if the driver did SAP and runs dry van
before talking about the price". Count only cases you can point to; never invent one.

For each pattern give "times" (how many cases show it) and "rule": one short standing order for the
assistant, in plain English, that would make it do the same. Leave out anything about one driver or
one recruiter only, anything about religion, national origin or race, and anything about money above
the rules. At most three patterns; none is a good answer when nothing repeats.
Answer only with the JSON object asked for."""
SCHEMA = {
    "type": "object",
    "properties": {
        "patterns": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"pattern": {"type": "string"}, "times": {"type": "integer"}, "rule": {"type": "string"}},
                "required": ["pattern", "times", "rule"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["patterns"],
    "additionalProperties": False,
}


def user_text(corrections, answers):
    lines = ["CORRECTIONS:"]
    for c in corrections[:MAX_ITEMS]:
        lines.append(f"- They wrote: {prompts._quote(c.get('situation'))} | Draft: {prompts._quote(c.get('appDraft'))} | "
                     f"He wrote: {prompts._quote(c.get('ownerReply'))}")
    lines.append("ANSWERS:")
    for a in answers[:MAX_ITEMS]:
        lines.append(f"- They wrote: {prompts._quote(a.get('recruiterText'))} | He answered: {prompts._quote(a.get('ownerReply'))}")
    return "\n".join(lines)


class Digest:
    def __init__(self, brain, hub, *, charge, budget_ok, log=print):
        self.brain, self.hub, self.charge, self.budget_ok, self.log = brain, hub, charge, budget_ok, log

    async def run_once(self):
        """Make this week's digest when it is due. @returns how many patterns were proposed."""
        data = await self.hub.digest() or {}
        if not data.get("due") or not self.budget_ok():
            return 0
        answer = await self.brain.structured(MODEL, JOB, user_text(data.get("corrections") or [], data.get("answers") or []),
                                             SCHEMA)
        self.charge(pricing.cost_usd(answer.get("model") or MODEL, answer.get("usage") or {}))
        try:
            patterns = [p for p in json.loads(answer.get("text") or "").get("patterns") or [] if isinstance(p, dict)]
        except (ValueError, AttributeError):
            self.log(f"[RA] weekly digest: no answer ({answer.get('problem') or 'unreadable'}); tried again later")
            return 0
        out = await self.hub.digest_done(data.get("weekStart"), patterns)
        self.log(f"[RA] weekly digest: {out.get('proposed', 0)} pattern(s) proposed to you")
        return int(out.get("proposed") or 0)
