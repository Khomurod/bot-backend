"""Safety's answer on a driver the owner posted to HIRING, told to the recruiter who offered him.

The owner, 11 December 2026: Safety answers under the owner's HIRING post (#Approved, #NotApproved
or a question such as "need old cdl, and consent clh"), and the recruiter waited until the owner
passed it on by hand. Now a new answer in the HIRING chat, replying to a card the owner posted (or
to the owner's tag under it), goes to the recruiter's chat. Only the Safety people ticked in Safety
Approvals count (the hub's `safetyUserIds`); dispatch or another recruiter writing under a card is
not Safety. When that list cannot be read, a relay waits for the owner's ✅ and never goes by itself.

- #Approved → "gtg by safety bro"; #NotApproved → "sorry bro, declined by safety". Fixed words,
  no model, and never the reason or anything from the MVR, PSP or Clearinghouse. "bro" only in a
  chat where the owner says it himself (courtesy.py): never to a woman or someone unknown.
- A question (old CDL, accident report, Clearinghouse consent, phone): the model writes the ask to
  the recruiter, and the usual certainty rules apply. A drug test or a start date stays the owner's:
  he is told, nothing is drafted.
- The chat: first the app's own record of where it built the post (hub /hiring-source), otherwise
  the card's "3rd party's referral" profile, if that person's private chat is one it reads and the
  driver's name is in it. Not sure: the draft waits for the owner's ✅; no chat at all: he is told.
- Once per answer (its event key), never when the owner already wrote in that chat after Safety
  answered, and the pre-send check reads it like every other message. The HIRING chat's cursor
  starts at its newest message, so answers from before are never relayed.
"""
import asyncio
import json
import re

import courtesy
import guards
import phones
import pricing
import privacy
import prompts

MODEL = "claude-sonnet-5-5"
HISTORY = 200
HOPS = 4
APPROVED = ("gtg by safety bro", "gtg by safety")
DECLINED = ("sorry bro, declined by safety", "sorry, declined by safety")
OWNER_ONLY = re.compile(r"\bdrug|\bdt\b|\bstart|\borientation|\bhotel|\bschedul", re.IGNORECASE)
PROFILE = re.compile(r"^(?:https?://)?t\.me/([A-Za-z0-9_]{4,32})/?$", re.IGNORECASE)
NOT_SURE = "not sure this is the chat where the driver was offered: check it first"
NO_SAFETY_LIST = "the Safety people list could not be read: is this Safety? check it first"
JOB = """You write for the HR manager of a US trucking company, in his own Telegram account, to a
third-party recruiter who offered a driver. The company's Safety team looked at the driver and asked
for something. Write the ask to the recruiter in one or two short messages, casual, the way the
manager writes (see the chat), in the chat's language: what Safety needs, nothing else.

Never say the driver is approved, declined or "good"; never mention anything from the MVR, PSP or
Clearinghouse report, a violation, an accident's details, or Safety's reasons; never name a price.
"confidence" is how sure you are that the messages ask exactly what Safety asked, 0 to 100.
Answer only with the JSON object asked for."""
SCHEMA = {
    "type": "object",
    "properties": {"messages": {"type": "array", "items": {"type": "string"}}, "confidence": {"type": "integer"},
                   "reason": {"type": "string"}},
    "required": ["messages", "confidence", "reason"],
    "additionalProperties": False,
}


def verdict(text):
    """'approved' | 'not_approved' | 'question' | None for a message under a card."""
    squeezed = str(text or "").lower().replace(" ", "")
    if "#notapproved" in squeezed:
        return "not_approved"
    if "#approved" in squeezed:
        return "approved"
    return "question" if str(text or "").strip() else None


def profile_username(card):
    for link in getattr(card, "links", ()) or ():
        found = PROFILE.match(str(link).strip())
        if found:
            return found.group(1)
    return ""


class SafetyRelay:
    def __init__(self, pipeline, sink=None, ignore_owner=False):
        """`sink` and `ignore_owner` are for a replay (live_replay.py): the decision is handed to `sink`
        instead of being recorded, and the owner having answered by hand since does not stop it."""
        self.p = pipeline
        self.lock = asyncio.Lock()
        self.sink = sink
        self.ignore_owner = ignore_owner

    async def _emit(self, *args, **kwargs):
        return await (self.sink or self.p._record)(*args, **kwargs)

    async def run_once(self):
        """Read the HIRING chat's new messages and relay each new Safety answer. Never throws for one answer."""
        async with self.lock:
            return await self._run()

    async def _run(self):
        p = self.p
        hiring = next(iter(p.hiring_ids()), None)
        # The HIRING chat's cursor is its own: a HIRING chat also read as a recruiter chat is left alone.
        if hiring is None or not p.active() or hiring in p.read_ids():
            return 0
        history = sorted(await p.reader.history(hiring, HISTORY), key=lambda m: m.id)
        if not history:
            return 0
        last = int(p.cursors.get(str(hiring), 0) or 0)
        if not last:
            await p._advance(hiring, history[-1].id)
            return 0
        by_id = {m.id: m for m in history}
        relayed = 0
        for m in history:
            if m.id <= last:
                continue
            try:
                relayed += int(await self._one(hiring, m, by_id))
            except Exception as err:  # noqa: BLE001 - one answer must not stop the rest
                p.log(f"[RA] Safety relay: HIRING #{m.id} skipped: {type(err).__name__}")
            await p._advance(hiring, m.id)
        return relayed

    async def _card(self, hiring, m, by_id):
        """The owner's card this message answers, following replies (fetching older ones), or None."""
        current = m
        for _ in range(HOPS):
            if not current.reply_to:
                return None
            parent = by_id.get(current.reply_to)
            if parent is None:
                found = await self.p.reader.by_ids(hiring, [current.reply_to])
                parent = found[0] if found else None
                if parent is None:
                    return None
                by_id[parent.id] = parent
            if parent.from_owner and phones.is_card(parent.text):
                return parent
            current = parent
        return None

    async def _one(self, hiring, m, by_id):
        if m.from_owner or not m.reply_to or str(m.sender_username or "").lower().endswith("bot"):
            return False
        kind = verdict(m.text)
        safety = self._safety_ids()
        if kind is None or (safety is not None and m.sender_id not in safety):
            return False
        card = await self._card(hiring, m, by_id)
        if card is None:
            return False
        p = self.p
        driver = phones.card_name(card.text) or "the driver"
        key = f"safety:{hiring}:{m.id}"
        about = f"Safety on {driver} (HIRING #{m.id})"
        chat_id, reply_to, sure = await self._source(hiring, card, driver)
        if chat_id is None:
            info = {"title": "HIRING"}
            decision = {"action": "ask_owner", "messages": [], "actions": [], "held_by": [],
                        "reason": f"{about}: {self._said(kind, m)}. I could not find the recruiter's chat: please tell them."}
            await self._emit("chat", hiring, info, [], "decided", decision, key=key)
            return True
        info = await p.reader.chat_brief(chat_id)
        recent = sorted(await p.reader.history(chat_id, 20), key=lambda x: x.id)
        if not self.ignore_owner and m.date and any(x.from_owner and x.date and x.date > m.date for x in recent):
            p.log(f"[RA] Safety relay: you already wrote in the chat after {about}")
            return False
        if kind == "question" and OWNER_ONLY.search(str(m.text)):
            decision = {"action": "ask_owner", "messages": [], "actions": [], "held_by": [],
                        "reason": f"{about} asked: \"{self._quote(m)}\". A drug test or a start is yours: nothing drafted."}
            await self._emit("chat", chat_id, info, [recent[-1].id] if recent else [], "decided", decision, key=key)
            return True
        decision, answer, cost = await self._decision(kind, m, chat_id, recent, about, driver)
        if not sure:
            decision["held_by"] = list(decision.get("held_by") or []) + [NOT_SURE]
        if safety is None:
            decision["held_by"] = list(decision.get("held_by") or []) + [NO_SAFETY_LIST]
        if reply_to:
            decision["reply_to"] = reply_to
        decision = privacy.scrub_decision(decision)
        lines = "\n".join(prompts._line(x) for x in recent[-15:])
        decision, checked = await p.finisher.presend.check(decision, to=info.get("title") or str(chat_id), chat_lines=lines,
                                                           note=f"a relay of Safety's answer: {self._said(kind, m)}")
        await self._emit("chat", chat_id, info, [recent[-1].id] if recent else [], "decided", decision, answer,
                        cost=cost + checked, key=key)
        return True

    async def _decision(self, kind, m, chat_id, recent, about, driver):
        base = {"action": "reply", "actions": [], "held_by": [], "reply_type": "hiring", "relay": kind}
        if kind in ("approved", "not_approved"):
            says_bro = await courtesy.owner_says_bro(self.p.reader, chat_id)
            words = (APPROVED if kind == "approved" else DECLINED)[0 if says_bro else 1]
            return {**base, "messages": [words], "confidence": 100, "reason": f"{about}: {self._said(kind, m)}"}, None, 0.0
        if not self.p.budget_ok():
            return {**base, "action": "ask_owner", "messages": [], "confidence": 0,
                    "reason": f"{about} asked: \"{self._quote(m)}\". The daily limit is reached: please ask the recruiter."}, None, 0.0
        chat = "\n".join(prompts._line(x) for x in recent[-12:])
        user = f"<chat>\n{chat}\n</chat>\nSafety asked about {driver}: \"{self._quote(m)}\""
        answer = await self.p.brain.structured(MODEL, JOB, user, SCHEMA)
        cost = pricing.cost_usd(answer.get("model") or MODEL, answer.get("usage") or {})
        self.p.charge(cost)
        try:
            data = json.loads(answer.get("text") or "")
            messages = [str(x).strip() for x in data.get("messages") or [] if str(x).strip()][:2]
            confidence = max(0, min(100, int(data.get("confidence"))))
        except (ValueError, TypeError, AttributeError):
            messages, confidence = [], 0
        if not messages:
            return {**base, "action": "ask_owner", "messages": [], "confidence": 0,
                    "reason": f"{about} asked: \"{self._quote(m)}\". I could not write the ask: please do."}, answer, cost
        decision = await courtesy.mind_bro({**base, "messages": messages, "confidence": confidence,
                                            "reason": f"{about} asked: \"{self._quote(m)}\""}, self.p.reader, chat_id)
        decision["held_by"] = guards.problems(decision["messages"], **self.p._limits())
        return decision, answer, cost

    async def _source(self, hiring, card, driver):
        """(chat id, the recruiter's message to answer, sure) or (None, None, False)."""
        p = self.p
        found = await p.hub.hiring_source(card.id)
        if found and str(found.get("chatId") or "").lstrip("-").isdigit():
            chat_id = int(found["chatId"])
            ids = [int(i) for i in found.get("messageIds") or [] if str(i).isdigit()]
            return chat_id, (ids[0] if ids else None), chat_id in p.allowed_ids()
        username = profile_username(card)
        if not username:
            return None, None, False
        try:
            chat_id = int(await p.reader.resolve(f"@{username}"))
        except Exception:  # noqa: BLE001 - an unknown or private profile: the owner is told
            return None, None, False
        if chat_id not in p.watched_ids():
            return None, None, False
        last = driver.split()[0] if driver and driver != "the driver" else ""
        hits = await p.reader.search(chat_id, last, 5) if len(last) >= 3 else []
        mine = [x for x in hits if not x.from_owner]
        return chat_id, (mine[0].id if mine else None), bool(mine)

    def _safety_ids(self):
        """The Safety people's Telegram ids, or None when the hub could not say (then nothing goes by itself)."""
        raw = self.p.settings.get("safetyUserIds")
        if not isinstance(raw, list) or not raw:
            return None
        return {int(i) for i in raw if str(i).isdigit()}

    @staticmethod
    def _quote(m):
        return " ".join(str(m.text or "").split())[:160]

    def _said(self, kind, m):
        return {"approved": "#Approved", "not_approved": "#NotApproved"}.get(kind) or f'asked "{self._quote(m)}"'
