"""What the chat model knows of HIRING: the drivers this recruiter already has there.

9 December 2026: a "Needs you" said a driver had not been posted to HIRING; he had been, the day
before. Before a conversation is decided, the HIRING chat set on the page is searched for the
owner's cards whose "3rd party's referral" points to this recruiter (phones.py), and their names
and dates go to the model. One search serves every chat for a few minutes.
"""
import time

import phones

CACHE_SECONDS = 300
MAX_CARDS = 8


class HiringCards:
    def __init__(self, reader, clock=time.monotonic):
        self.reader = reader
        self.clock = clock
        self.cached = (None, 0.0, [])

    async def _posts(self, hiring_id):
        key, at, posts = self.cached
        if key == hiring_id and self.clock() - at < CACHE_SECONDS:
            return posts
        posts = await self.reader.search(int(hiring_id), phones.SEARCH, phones.SEARCH_LIMIT)
        self.cached = (hiring_id, self.clock(), posts)
        return posts

    async def text(self, settings, recruiter_id, username):
        """The <hiring> block for the chat prompt, or "" when no HIRING chat is set."""
        hiring_id = settings.get("hiringChatId")
        if not hiring_id or not (recruiter_id or username):
            return ""
        try:
            posts = await self._posts(hiring_id)
        except Exception:  # noqa: BLE001 - the model is told it could not be checked, never "not posted"
            return "<hiring>HIRING could not be read just now: do not say a driver was or was not posted.</hiring>\n"
        cards = [m for m in posts if m.from_owner and phones.is_card(m.text)
                 and phones.refers_to(getattr(m, "links", ()), recruiter_id, username)]
        if not cards:
            return "<hiring>No driver of this recruiter in HIRING's recent posts.</hiring>\n"
        lines = [f"- {phones.card_name(m.text)} ({m.date.strftime('%Y-%m-%d') if m.date else 'date unknown'})"
                 for m in sorted(cards, key=lambda m: m.id, reverse=True)[:MAX_CARDS]]
        return "<hiring>This recruiter's drivers already posted to HIRING, newest first:\n" + "\n".join(lines) + "\n</hiring>\n"
