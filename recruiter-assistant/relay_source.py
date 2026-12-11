"""The chat a driver posted to HIRING came from: where Safety's answer on him goes back (safety_relay.py).

In order:
1. the app's own record of where it built the post (hub /hiring-source);
2. the card's "3rd party's referral" profile: that person's private chat, when it is one the app reads;
3. otherwise the watched groups where that person wrote in the 48 hours before the card was posted
   (11 December 2026: a recruiter offered a driver in a group, and the relay found no chat). Exactly
   one such group is the chat; none or several, and no chat is guessed: the owner is told.

Sure (the answer may go by itself) when the person typed the driver's name there, or when, in the
48 hours before the card, they sent exactly ONE batch of papers there (an album, or photos and files
less than ~10 minutes apart) and no other card of theirs was posted from 48 hours before this one
until Safety answered. The answer then replies to the batch's first photo, so it is plain which driver
it is about. Anything else waits for the owner's ✅.
"""
import re
from datetime import datetime, timedelta, timezone

import phones

WINDOW = timedelta(hours=48)
BATCH_GAP = timedelta(minutes=10)
FROM_LIMIT = 50
PROFILE = re.compile(r"^(?:https?://)?t\.me/([A-Za-z0-9_]{4,32})/?$", re.IGNORECASE)


def profile_username(card):
    for link in getattr(card, "links", ()) or ():
        found = PROFILE.match(str(link).strip())
        if found:
            return found.group(1)
    return ""


def is_paper(m):
    """A photo or a file, the way a driver's CDL, medical card or MVR arrives."""
    media = str(getattr(m, "media", "") or "")
    return media in ("photo", "link photo") or media.startswith("document")


def batches(messages):
    """The papers among these messages, in batches, oldest first: one album, or papers ~10 minutes apart."""
    out = []
    for m in sorted(messages, key=lambda x: x.id):
        if not is_paper(m):
            continue
        last = out[-1][-1] if out else None
        same_album = last is not None and bool(m.album) and m.album == last.album
        close = last is not None and m.date and last.date and m.date - last.date <= BATCH_GAP
        if same_album or close:
            out[-1].append(m)
        else:
            out.append([m])
    return out


class Source:
    def __init__(self, pipeline):
        self.p = pipeline

    async def find(self, hiring, card, driver, answered_at=None):
        """(chat id, the recruiter's message to answer, sure, why) — chat id None (and why said) when not found."""
        p = self.p
        found = await p.hub.hiring_source(card.id)
        if found and str(found.get("chatId") or "").lstrip("-").isdigit():
            chat_id = int(found["chatId"])
            ids = [int(i) for i in found.get("messageIds") or [] if str(i).isdigit()]
            return chat_id, (ids[0] if ids else None), chat_id in p.allowed_ids(), ""
        username = profile_username(card)
        if not username:
            return None, None, False, "the card has no referral profile"
        try:
            person = int(await p.reader.resolve(f"@{username}"))
        except Exception:  # noqa: BLE001 - an unknown or renamed profile: the owner is told
            return None, None, False, f"@{username} on the card is not a Telegram account now"
        watched = p.watched_ids()
        if person in watched:
            chat_id = person
            theirs = await self._from(chat_id, person, card.date) if person > 0 else []
        elif person > 0 and card.date:
            groups = []
            for chat in sorted(c for c in watched if c < 0 and c != hiring):
                mine = await self._from(chat, person, card.date)
                if mine:
                    groups.append((chat, mine))
            if len(groups) != 1:
                where = "none of the watched groups" if not groups else f"{len(groups)} watched groups"
                return None, None, False, (f"@{username}'s private chat is not one I read, and they wrote in {where} "
                                           "in the 48 hours before the post")
            chat_id, theirs = groups[0]
        else:
            return None, None, False, f"@{username}'s chat is not one I read"
        named = await self._named(chat_id, person, driver)
        if named:
            return chat_id, named, True, ""
        papers = batches(theirs)
        if len(papers) == 1 and not await self._other_cards(hiring, card, person, username, answered_at):
            return chat_id, papers[0][0].id, True, ""
        # Not sure: in a group the draft still answers the person's own message, so it is plain who it is for.
        return chat_id, (theirs[-1].id if chat_id < 0 and theirs else None), False, ""

    async def _from(self, chat_id, person, posted):
        """The person's messages in this chat in the 48 hours before the card; [] when they cannot be read."""
        if posted is None:
            return []
        try:
            found = await self.p.reader.messages_from(chat_id, person, posted, FROM_LIMIT)
        except Exception as err:  # noqa: BLE001 - one unreadable chat is skipped, never guessed
            self.p.log(f"[RA] Safety relay: chat {chat_id} not read: {type(err).__name__}")
            return []
        return [m for m in found if m.date and posted - WINDOW <= m.date <= posted]

    async def _named(self, chat_id, person, driver):
        """The person's message that names the driver (his last name), or None."""
        last = driver.split()[0] if driver and driver != "the driver" else ""
        hits = await self.p.reader.search(chat_id, last, 5) if len(last) >= 3 else []
        mine = [x for x in hits if not x.from_owner and (chat_id == person or x.sender_id == person)]
        return mine[0].id if mine else None

    async def _other_cards(self, hiring, card, person, username, answered_at):
        """True when another card of this person's was posted from 48 hours before this one until Safety
        answered, or when HIRING cannot be read (then it is not sure)."""
        try:
            posts = await self.p.reader.search(int(hiring), phones.SEARCH, phones.SEARCH_LIMIT)
        except Exception:  # noqa: BLE001 - unknown is never sure
            return True
        until = answered_at or datetime.now(timezone.utc)
        return any(m.id != card.id and m.from_owner and phones.is_card(m.text) and m.date
                   and card.date - WINDOW <= m.date <= until
                   and phones.refers_to(getattr(m, "links", ()), person if person > 0 else None, username)
                   for m in posts)
