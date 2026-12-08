"""Which Claude model answers: cheapest first, a stronger one only when needed.

docs/architecture/recruiter-assistant.md → Model cascade. The owner's model
setting "cascade" (migration 0122) asks Haiku first, then Sonnet, then Opus,
and stops at the first answer that stands:

- An answer stands when the model is at least `autoMinConfidence` percent sure
  (the owner's Auto bar) and the decision is not a question to the owner. A
  draft the guards held is a question to the owner, so it goes up too: every
  tier's answer passes the same code guards (decisions.py) before it counts.
- Haiku's answer never stands when it is high-stakes: money in the draft,
  posting to HIRING or acting elsewhere, a refusal, or Safety's verdict.
  Sonnet decides those at least.
- When the recruiter's new messages name money, Haiku is skipped.
- A scan stands when every post the model picked is sure enough; "nothing
  fits" from Haiku stands too (the code rules already dropped the obvious ones).
- Before each stronger tier the daily limit is checked again; at the limit the
  last answer is used (an unsure one goes to the owner with ✅, as always).
- Every tier is recorded (model, what it chose, how sure, cost), so the page
  can show where decisions were made and what they cost.

With "trial" on (and a single model chosen), Haiku is asked alongside on every
decision and only RECORDED: nothing it says is sent. That gives the owner real
numbers before switching the cascade on.
"""
import re

import guards

HAIKU = "claude-haiku-5-5"
SONNET = "claude-sonnet-5-5"
OPUS = "claude-opus-5-5"
CASCADE = "cascade"
TIERS = (HAIKU, SONNET, OPUS)
# The owner's chat with the assistant: few, mixed requests; one solid model.
CHAT_WITH_OWNER = SONNET

STAKES = re.compile(
    r"\b(sorry|no go|declined|not approved|unfortunately|safety|gtg|approved|we don'?t|we do not|can'?t)\b",
    re.IGNORECASE,
)


def concrete(model):
    """The model to use for one call where no cascade applies."""
    return CHAT_WITH_OWNER if model == CASCADE else model


def chat_models(model, new_texts):
    """The models to ask, in order, for a conversation."""
    if model != CASCADE:
        return [model]
    money = any(guards.amounts(str(t or "")) for t in new_texts)
    return list(TIERS[1:] if money else TIERS)


def scan_models(model):
    return list(TIERS) if model == CASCADE else [model]


def high_stakes(decision):
    if decision.get("action") == "post_hiring" or decision.get("actions"):
        return True
    text = " ".join(str(m) for m in decision.get("messages") or [])
    return bool(guards.amounts(text) or STAKES.search(text))


def _confidence(item):
    try:
        return int(item.get("confidence") or 0)
    except (TypeError, ValueError):
        return 0


def chat_stands(decision, model, min_confidence):
    """Whether this model's decision is the one to use, or the next model is asked."""
    if decision.get("action") == "ask_owner":
        return False
    if _confidence(decision) < min_confidence:
        return False
    return not (model == HAIKU and high_stakes(decision))


def scan_stands(matches, min_confidence):
    return all(m.get("action") == "reply" and _confidence(m) >= min_confidence for m in matches)


def chat_tier(model, decision, cost):
    return {"model": model, "action": decision.get("action"), "confidence": _confidence(decision), "costUsd": round(cost, 5)}


def scan_tier(model, matches, cost):
    return {"model": model, "picked": len(matches), "costUsd": round(cost, 5)}


async def run(models, ask, settle, budget_ok):
    """Ask the models in order until one's result stands.

    ask(model) -> (answer, cost); settle(model, answer, cost) -> (result, stands, tier).
    @returns (answer, result, total_cost, tiers). `result` is None only when the
    first model could not be reached at all (nothing was paid: try again later).
    """
    tiers = []
    total = 0.0
    last = (None, None)
    for i, model in enumerate(models):
        if i and not budget_ok():
            break
        answer, cost = await ask(model)
        total += cost
        if answer.get("problem") and not answer.get("usage"):
            if not tiers:
                return answer, None, total, tiers
            break
        result, stands, tier = settle(model, answer, cost)
        tiers.append(tier)
        last = (answer, result)
        if stands:
            break
    return last[0], last[1], total, tiers
