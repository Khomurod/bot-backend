"""What happens to a conversation's decision between the model's answer and the record.

In order (each step is its own module; this only strings them together, so pipeline.py stays small):
1. a driver's phone goes to his HIRING card (phones.py), with Safety's answers from HIRING;
2. documents that arrive later for a driver already posted are offered under his post (an
   `add_docs` action, always held for the owner's ✅; 11 December 2026);
3. "bro" only where the owner says it (courtesy.py);
4. a bare yes/no to a negative question is never acted on (ambiguity.py);
5. dates of birth, licence numbers and addresses out of the reason (privacy.py);
6. a lease driver without a team waits for the owner's ✅ (the owner, 11 December 2026: lease only for
   team drivers, never lease-to-own); this reads the chat itself, never the rules text;
7. the pre-send check reads every outgoing message (presend.py);
8. a HIRING post the model proposed from the recruiter's documents becomes a preview for the
   owner's ✅ (hiring_post.py), once per driver.
"""
import re
import time

import ambiguity
import courtesy
import hiring
import hiring_post
import phones
import prefilter
import presend
import privacy
import prompts

DOCS_HELD = "documents for a HIRING post: your ✅ first"
LEASE_HELD = "lease is for team drivers only: your call"
# A team driver, said near "driver" or "lease"; "morning team" or "hi team" in a chat is a greeting.
TEAM_DRIVERS = re.compile(r"\bteams?\b(?:\W+\w+){0,3}?\W+(?:drivers?|lease)\b|\b(?:drivers?|lease)\b(?:\W+\w+){0,3}?\W+teams?\b",
                          re.IGNORECASE)
GREETING = re.compile(r"\b(?:hi|hello|hey|morning|evening|afternoon|dear|salom|assalom\w*(?:\s+alay?kum)?)\W+team\b",
                      re.IGNORECASE)
PROPOSED_FOR = 24 * 3600


def lease_offer(history):
    """True when the recruiter's words in the chat offer a lease driver with no team, or lease-to-own.

    10 December 2026: "$700 works bro, if qualified" was about to go by itself for a lease-to-rent solo
    driver; the lease was only in the recruiter's post the owner had forwarded into the chat. So the
    recruiter's own messages and every forward count, over the whole history the model read.
    """
    words = " ".join(str(m.text or "") for m in history if not m.from_owner or m.forwarded)
    if prefilter.LEASE_TO_OWN.search(words):
        return True
    # "solo" anywhere wins over a team: a hold costs one ✅, a solo lease sent by itself costs a deal.
    solo = bool(prefilter.SOLO.search(words))
    return bool(prefilter.LEASE.search(words)) and (solo or not TEAM_DRIVERS.search(GREETING.sub(" ", words)))


def _key(name):
    return " ".join(sorted(w for w in str(name or "").upper().split() if len(w) > 1))


class ChatFinish:
    def __init__(self, pipeline, clock=time.monotonic):
        self.p = pipeline
        self.clock = clock
        self._checker = None
        self.proposed = {}

    @property
    def presend(self):
        """Made on first use: the pipeline is still being built when this is."""
        if self._checker is None:
            p = self.p
            self._checker = presend.PreSend(p.brain, lambda: p.settings, p.charge, p.budget_ok, log=p.log)
        return self._checker

    async def _answers(self):
        hiring_id = self.p.settings.get("hiringChatId")
        if not hiring_id:
            return [], {}
        try:
            return await self.p.hiring_cards.read(hiring_id)
        except Exception:  # noqa: BLE001 - phones and documents then ask the owner
            return [], {}

    async def finish(self, decision, *, chat_id, info, history, new, theirs, hiring_text, dry=False):
        """(the decision to record, the extra cost of the pre-send check). `dry` (a replay, live_replay.py):
        a HIRING post is only noted (`hiring_planned`), never proposed to the hub."""
        posts, answers = await self._answers()
        theirs_texts = [m.text for m in new if not m.from_owner]
        decision = await phones.attach(decision, reader=self.p.reader, settings=self.p.settings,
                                       recruiter_id=theirs.sender_id, username=theirs.sender_username,
                                       new_texts=theirs_texts, statuses=answers)
        decision = self._docs(decision, posts, chat_id, theirs)
        decision = await courtesy.mind_bro(decision, self.p.reader, chat_id)
        decision = ambiguity.check(decision, history, new)
        decision = self._lease(decision, history)
        plan = decision.pop("hiring_post", None)
        decision = privacy.scrub_decision(decision)
        lines = "\n".join(prompts._line(m) for m in history[-15:])
        decision, cost = await self.presend.check(decision, to=info.get("title") or str(chat_id), chat_lines=lines,
                                                  hiring_text=hiring_text)
        if dry:
            decision["hiring_planned"] = bool(plan)
        elif plan:
            decision = await self._propose(decision, plan, posts, chat_id, info, theirs)
        return decision, cost

    async def check_opening(self, match, post, info):
        """An opening to a post's author through the pre-send check: (match, cost)."""
        lines = prompts._line(post)
        return await self.presend.check(match, to=f"the author of post #{post.id} in {info.get('title') or 'the group'}",
                                        chat_lines=lines, note="an opening message; the post is forwarded with it")

    @staticmethod
    def _lease(decision, history):
        """Anything that would go out to a lease driver's recruiter waits for the owner's ✅."""
        if not (decision.get("messages") or decision.get("actions")) or not lease_offer(history):
            return decision
        return {**decision, "held_by": list(decision.get("held_by") or []) + [LEASE_HELD]}

    def _docs(self, decision, posts, chat_id, theirs):
        docs = decision.pop("hiring_docs", None)
        hiring_id = self.p.settings.get("hiringChatId")
        if not docs or not hiring_id:
            return decision
        card, _, already = phones.pick_card(posts, theirs.sender_id, theirs.sender_username, docs["driver"])
        card = card or already
        if card is None:
            return self._say(decision, f"(documents for {docs['driver']}: no HIRING post found for them)")
        action = {"type": "add_docs", "to": str(int(hiring_id)), "card_id": int(card.id), "from_chat": str(chat_id),
                  "message_ids": docs["message_ids"], "driver": phones.card_name(card.text)[:90]}
        return {**decision, "actions": list(decision.get("actions") or []) + [action],
                "held_by": list(decision.get("held_by") or []) + [DOCS_HELD]}

    async def _propose(self, decision, plan, posts, chat_id, info, theirs):
        name = f"{plan.get('last_name') or ''} {plan.get('first_name') or ''}"
        key = (chat_id, _key(name))
        posted = any(_key(phones.card_name(m.text)) == key[1] for m in posts if m.from_owner and phones.is_card(m.text)
                     and phones.refers_to(getattr(m, "links", ()), theirs.sender_id, theirs.sender_username))
        if posted or self.clock() - self.proposed.get(key, -PROPOSED_FOR) < PROPOSED_FOR:
            return decision
        try:
            post, source = await hiring_post.build(self.p.reader, self.p.settings, plan, chat_id, theirs.sender_id)
            event = await hiring_post.event(self.p.reader, post, source, source_kind="chat",
                                            command=f"From the chat with {info.get('title') or chat_id}",
                                            reason="The recruiter sent the driver's documents.", model=None, cost=0.0)
            await self.p.hub.record(event)
            self.proposed[key] = self.clock()
            return decision
        except hiring.Refused as err:
            note = f"(HIRING post not prepared: {err})"
        except Exception as err:  # noqa: BLE001 - said in the decision's reason, never guessed around
            note = f"(HIRING post not prepared: {type(err).__name__})"
        return self._say(decision, note)

    @staticmethod
    def _say(decision, note):
        """The decision with a note the owner must see: a silent one, which is never told, becomes "Needs you"."""
        reason = f"{decision.get('reason') or ''} {note}".strip()
        if decision.get("action") == "silent" and not decision.get("actions"):
            return {**decision, "action": "ask_owner", "reason": reason, "always_tell": True}
        return {**decision, "reason": reason}
