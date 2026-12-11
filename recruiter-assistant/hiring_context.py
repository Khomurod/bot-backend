"""What the chat model knows of HIRING: this recruiter's drivers there, and Safety's answer for each.

9 December 2026: a "Needs you" said a driver had not been posted to HIRING; he had been, the day
before. 11 December 2026: a draft said "safety still checking him" a minute after Safety's
#NotApproved. Before a conversation is decided, the HIRING chat set on the page is searched for
the owner's cards whose "3rd party's referral" points to this recruiter (phones.py), and its
recent messages are read for the answers under each card (#Approved, #NotApproved, or a question).
One read serves every chat for a few minutes, and a new message in HIRING (Safety's answer, the
owner's new card) drops it at once (forget(), called by the worker: 11 December 2026, the decline
came a minute before the draft and the draft still said "checking").
"""
import time

import phones

CACHE_SECONDS = 300
MAX_CARDS = 8
HISTORY = 200
APPROVED, NOT_APPROVED = "Safety #Approved", "Safety #NotApproved"


def statuses(history, card_ids):
    """{card id: Safety's answer} from the replies under each card (or under the owner's tag under it)."""
    by_id = {m.id: m for m in history}

    def card_of(m):
        current, hops = m, 0
        while current is not None and hops < 4:
            if current.id in card_ids:
                return current.id
            current = by_id.get(current.reply_to) if current.reply_to else None
            hops += 1
        return None

    out = {}
    for m in sorted(history, key=lambda m: m.id):
        card = card_of(m) if m.reply_to else None
        if card is None:
            continue
        squeezed = str(m.text or "").lower().replace(" ", "")
        if "#notapproved" in squeezed:
            out[card] = NOT_APPROVED
        elif "#approved" in squeezed:
            out[card] = APPROVED
        elif not m.from_owner and out.get(card) not in (APPROVED, NOT_APPROVED) and str(m.text or "").strip():
            out[card] = f'Safety asked: "{" ".join(str(m.text).split())[:80]}"'
    return out


class HiringCards:
    def __init__(self, reader, clock=time.monotonic):
        self.reader = reader
        self.clock = clock
        self.cached = (None, 0.0, [], {})

    def forget(self):
        """HIRING changed: the next read asks Telegram again."""
        self.cached = (None, 0.0, [], {})

    async def read(self, hiring_id):
        """(the owner's recent cards, {card id: Safety's answer}), read once in a few minutes."""
        key, at, posts, answers = self.cached
        if key == hiring_id and self.clock() - at < CACHE_SECONDS:
            return posts, answers
        posts = await self.reader.search(int(hiring_id), phones.SEARCH, phones.SEARCH_LIMIT)
        cards = {m.id for m in posts if m.from_owner and phones.is_card(m.text)}
        try:
            history = await self.reader.history(int(hiring_id), HISTORY)
        except Exception:  # noqa: BLE001 - the cards are still known; their answers are not
            history = []
        answers = statuses(list(history) + list(posts), cards)
        self.cached = (hiring_id, self.clock(), posts, answers)
        return posts, answers

    async def text(self, settings, recruiter_id, username):
        """The <hiring> block for the chat prompt, or "" when no HIRING chat is set."""
        hiring_id = settings.get("hiringChatId")
        if not hiring_id or not (recruiter_id or username):
            return ""
        try:
            posts, answers = await self.read(hiring_id)
        except Exception:  # noqa: BLE001 - the model is told it could not be checked, never "not posted"
            return "<hiring>HIRING could not be read just now: do not say a driver was or was not posted.</hiring>\n"
        cards = [m for m in posts if m.from_owner and phones.is_card(m.text)
                 and phones.refers_to(getattr(m, "links", ()), recruiter_id, username)]
        if not cards:
            return "<hiring>No driver of this recruiter in HIRING's recent posts.</hiring>\n"
        lines = []
        for m in sorted(cards, key=lambda m: m.id, reverse=True)[:MAX_CARDS]:
            day = m.date.strftime("%Y-%m-%d") if m.date else "date unknown"
            lines.append(f"- {phones.card_name(m.text)} ({day}): {answers.get(m.id, 'no Safety answer yet')}")
        return ("<hiring>This recruiter's drivers already posted to HIRING, newest first, with Safety's answer:\n"
                + "\n".join(lines) + "\n</hiring>\n")
