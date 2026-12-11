"""Photos the owner gives the assistant himself → a HIRING post (11 December 2026).

docs/architecture/recruiter-assistant-talk.md → Photos to HIRING. CDLs and medical cards also come
by email or Facebook, so the owner sends the photos to the Wenze bot or picks them in "Talk to the
assistant", with a few words ("send to hiring, from April"). The hub keeps them in memory only
(uploads.js); here they are read into memory only too, never written to disk or a log.

- The model (Opus, as for the owner's HIRING command) reads the photos and the owner's words: the
  name, the birth year (only to check the age limit, kept nowhere), the CDL class, the CDL-A original
  issue date (only for the years), the restrictions, the medical card's expiry, which photo is which,
  and whom the owner named. Never a licence number, a date of birth or an address.
- The rules are checked in code (hiring.build_upload): CDL-A, the minimum years, the age limit;
  automatic-only is fine; pay the owner did not give is the standard 80 CPM; a CPM above
  his ceiling or years nobody can read are warnings in the preview, not refusals. The photos go as one
  album in the order CDL front, CDL back, medical card; any other photo is left out and said so.
- The referral link is the recruiter the owner named, found among the chats it reads (their current
  @username), never made up. No name, or one that fits no chat or several: the owner is asked, and
  his next words carry on with the same photos.
- One post per driver: a driver whose name is already on one of the owner's HIRING cards is said so
  and nothing is posted.
- Then the hub shows the owner the photos and the exact caption with ✅; the outbox posts the album
  from the owner's account and the owner's tag under it. The post's source is the recruiter's chat,
  so Safety's answer can be passed on there (safety_relay.py).
"""
import base64
import json
import re
import time
import uuid
from datetime import datetime, timezone

import hiring
import phones
import pricing

MODEL = "claude-opus-5-5"
ORDER = ("cdl_front", "cdl_back", "med_card")
KEEP_SECONDS = 7200
MAX_KEPT = 20
READ_SCHEMA = {
    "type": "object",
    "properties": {
        "photos": {"type": "array", "items": {
            "type": "object",
            "properties": {"n": {"type": "integer"},
                           "kind": {"type": "string", "enum": ["cdl_front", "cdl_back", "med_card", "other"]}},
            "required": ["n", "kind"], "additionalProperties": False}},
        "last_name": {"type": "string"}, "first_name": {"type": "string"},
        "birth_year": {"type": "integer"}, "cdl_class": {"type": "string"},
        "cdl_a_original_issue": {"type": "string"},
        "restrictions": {"type": "array", "items": {"type": "string"}},
        "med_card_expires": {"type": "string"}, "recruiter": {"type": "string"}, "cpm": {"type": "integer"},
        "comment": {"type": "string"},
    },
    "required": ["photos", "last_name", "first_name", "birth_year", "cdl_class", "cdl_a_original_issue",
                 "restrictions", "med_card_expires", "recruiter", "cpm", "comment"],
    "additionalProperties": False,
}
READ_JOB = """You read photos of a truck driver's documents that the owner of a US trucking company sent you,
with a few words of his, to post the driver to the company's HIRING group. Photos are numbered from 1.

Return:
- photos: for each photo its number "n" and what it shows: cdl_front, cdl_back, med_card (the DOT medical
  examiner's certificate), or other;
- last_name and first_name as on the CDL, letters only;
- birth_year: the year only (0 when you cannot read it);
- cdl_class: "A", "B" or "C" as on the CDL ("" when unreadable);
- cdl_a_original_issue: the CDL-A original issue date as YYYY-MM-DD when the CDL shows it ("" otherwise);
- restrictions: the CDL restrictions in plain words (for example "automatic only"), [] when none;
- med_card_expires: the medical card's expiry as YYYY-MM ("" when there is none);
- recruiter: the person the owner says the driver is from ("from April" → "April"), "" when he names none;
- cpm: the pay per mile the owner gave in his words, 0 when he gave none;
- comment: words the owner wants under the card ("he is ready asap, in IL now"), "" when none.
Never write a licence number, a full date of birth or an address anywhere."""


def _words(message):
    """The owner's words for this upload: his text, or what he chose from the assistant's question."""
    return " ".join(str(message.get("text") or "").split())[:300]


def _named(message, reading):
    """(chat id he chose, or None; the name he gave, or "")."""
    chosen = re.search(r"\(from chat (-?\d{1,20})\)", str(message.get("context") or ""))
    if chosen:
        return int(chosen.group(1)), ""
    words = _words(message)
    said = re.search(r"\b(?:from|ot|от|dan)\s+(@?[\w' .-]{2,40})", words, re.IGNORECASE)
    if said:
        return None, said.group(1).strip(" .")
    if message.get("answering") and 1 < len(words) <= 40:
        return None, words.strip(" .")
    return None, str(reading.get("recruiter") or "").strip()


class PhotoPost:
    def __init__(self, reader, brain, hub, settings_of, read_ids, *, charge, budget_ok, log=print,
                 clock=time.monotonic, today=lambda: datetime.now(timezone.utc).date()):
        self.reader, self.brain, self.hub = reader, brain, hub
        self.settings_of, self.read_ids = settings_of, read_ids
        self.charge, self.budget_ok, self.log = charge, budget_ok, log
        self.clock, self.today = clock, today
        # What was read from an upload while the owner is asked who it is from: memory only, briefly.
        self.readings = {}

    async def run(self, message, context=None):
        """@returns (words for the owner, choices or None)."""
        upload = message["upload"]
        uid = upload["id"]
        settings = self.settings_of()
        if settings.get("mode") not in ("ask", "auto") or settings.get("paused"):
            return await self._drop(uid, "Posting needs the assistant in Ask me first or Auto, not paused. "
                                         "Send the photos again then.")
        if not settings.get("hiringChatId"):
            return await self._drop(uid, "No HIRING chat is set on the settings page yet, so I cannot post there.")
        reading = self._kept(uid)
        answering = reading is not None
        if reading is None:
            reading = await self._read(uid, int(upload["count"]), _words(message))
            if isinstance(reading, str):
                return await self._drop(uid, reading)
        order = [(int(p["n"]) - 1, p["kind"]) for p in reading.get("photos") or [] if p.get("kind") in ORDER]
        order = sorted({k: (n, k) for n, k in reversed(order) if 0 <= n < int(upload["count"])}.values(),
                       key=lambda x: ORDER.index(x[1]))
        chat_id, name = _named({**message, "answering": answering}, reading)
        person, source, ask = await self._recruiter(chat_id, name)
        if ask:
            self._keep(uid, reading)
            await self.hub.upload_asking(uid)
            return ask
        try:
            destination = await self.reader.chat_brief(int(settings["hiringChatId"]))
            post = hiring.build_upload(reading, upload_id=uid, order=order, person=person, source=source,
                                       destination=destination, settings=settings, today=self.today())
        except hiring.Refused as err:
            return await self._drop(uid, f"Not posted: {err}.")
        already = await self._already(int(settings["hiringChatId"]), post["driver"])
        if already:
            return await self._drop(uid, f"{post['driver']} is already in HIRING ({already}): nothing was posted.")
        return await self._propose(uid, post, reading, order, int(upload["count"]), _words(message))

    async def _read(self, uid, count, words):
        """What the photos show, or words saying why they could not be read."""
        if not self.budget_ok():
            return "The daily limit is reached, so I cannot read the photos until tomorrow."
        blocks = [{"type": "text", "text": f"The owner wrote: {json.dumps(words)}\nThe photos follow, each after its number."}]
        for n in range(count):
            try:
                f = await self.hub.upload_file(uid, n)
            except Exception:  # noqa: BLE001 - said to the owner below
                f = None
            if not f:
                return "The photos are gone (the server restarted, or it took too long): please send them again."
            blocks += [{"type": "text", "text": f"Photo {n + 1}:"},
                       {"type": "image", "source": {"type": "base64", "media_type": f["mime"],
                                                    "data": base64.b64encode(f["data"]).decode("ascii")}}]
        answer = await self.brain.structured(MODEL, READ_JOB, blocks, READ_SCHEMA, effort="medium")
        cost = pricing.cost_usd(answer.get("model") or MODEL, answer.get("usage") or {})
        self.charge(cost)
        await self._record_cost(cost)
        try:
            return json.loads(answer.get("text") or "")
        except (TypeError, ValueError):
            return f"I could not read the photos ({answer.get('problem') or 'no answer'}). Please send them again."

    async def _recruiter(self, chat_id, name):
        """(the recruiter's account, the chat with them, None) or (None, None, (question, choices))."""
        found = []
        if chat_id is not None and chat_id in self.read_ids():
            found = [await self.reader.chat_brief(chat_id)]
        elif name.startswith("@"):
            try:
                resolved = int(await self.reader.resolve(name))
                if resolved in self.read_ids():
                    found = [await self.reader.chat_brief(resolved)]
            except Exception:  # noqa: BLE001 - an unknown @username is asked about, never guessed
                found = []
        elif name:
            found = await self._matches(name)
        if len(found) == 1 and found[0].get("is_private"):
            person = await self.reader.person(int(found[0]["id"]))
            return person, found[0], None
        if not name and chat_id is None:
            return None, None, ("Who is this driver from? Write their name as in your Telegram chats, or their "
                                "@username, and I will prepare the post.", None)
        if not found:
            return None, None, (f"I could not find {name or 'that recruiter'} among the chats I read. Who is it "
                                "from? Write their name as in your chats, or their @username.", None)
        choices = [{"label": f"{b['title']}" + (f" (@{b['username']})" if b.get("username") else ""),
                    "value": f"from chat {b['id']}"} for b in found[:5]]
        return None, None, (f"Several chats fit {name}: which one?", choices)

    async def _matches(self, name):
        word = re.compile(rf"(?<![\w]){re.escape(name.lower())}(?![\w])")
        out = []
        for chat_id in sorted(self.read_ids()):
            if chat_id <= 0:
                continue
            try:
                b = await self.reader.chat_brief(chat_id)
            except Exception:  # noqa: BLE001 - an unreadable chat is left out
                continue
            # The referral is a person: only private chats, never a group.
            if b.get("is_private") and (word.search(str(b.get("title") or "").lower())
                                        or str(b.get("username") or "").lower() == name.lower()):
                out.append(b)
        return out

    async def _already(self, hiring_id, driver):
        """The owner's HIRING card for this driver ("#id, date"), or ""."""
        key = " ".join(sorted(w for w in driver.upper().split() if len(w) > 1))
        try:
            posts = await self.reader.search(hiring_id, phones.SEARCH, phones.SEARCH_LIMIT)
        except Exception:  # noqa: BLE001 - not knowing is said, never posted twice blindly
            return "HIRING could not be read to check"
        for m in posts:
            name = phones.card_name(m.text) if m.from_owner and phones.is_card(m.text) else ""
            if name and " ".join(sorted(w for w in name.upper().split() if len(w) > 1)) == key:
                return f"#{m.id}, {m.date.strftime('%Y-%m-%d') if m.date else 'date unknown'}"
        return ""

    async def _propose(self, uid, post, reading, order, count, words):
        left_out = [str(n + 1) for n in range(count) if n not in {i for i, _ in order}]
        restrictions = ", ".join(str(r) for r in reading.get("restrictions") or []) or "none"
        expiry = str(reading.get("med_card_expires") or "")[:7] or "not read"
        reason = (f"Read from your photos: CDL {str(reading.get('cdl_class') or '?')[:3]}, restrictions: {restrictions[:80]}; "
                  f"medical card until {expiry}." + (f" Left out: photo {', '.join(left_out)} (not a CDL or medical card)."
                                                      if left_out else ""))
        event = {"eventKey": uuid.uuid4().hex, "source": "command", "chatId": str(post["from_chat"]),
                 "chatTitle": post["fromTitle"], "messageIds": [], "outcome": "decided", "action": "post_hiring",
                 "draft": {"hiring": post, "command": words[:500]}, "reason": reason, "model": MODEL, "costUsd": 0}
        self.readings.pop(uid, None)
        try:
            result = await self.hub.record(event)
        except Exception as err:  # noqa: BLE001 - e.g. the HIRING chat on the page changed meanwhile
            self.log(f"[RA] the photo post was not recorded: {type(err).__name__}")
            return await self._drop(uid, "The server refused the post, so nothing will be posted. Please send it again.")
        if result.get("notified"):
            return "The preview is in the Wenze bot: press ✅ there to post it to HIRING.", None
        return await self._drop(uid, "I could not show you the preview in the Wenze bot, so nothing will be posted.")

    def _kept(self, uid):
        kept = self.readings.get(uid)
        return kept[1] if kept and self.clock() - kept[0] < KEEP_SECONDS else None

    def _keep(self, uid, reading):
        self.readings = {k: v for k, v in self.readings.items() if self.clock() - v[0] < KEEP_SECONDS}
        while len(self.readings) >= MAX_KEPT:
            self.readings.pop(next(iter(self.readings)))
        self.readings[uid] = (self.clock(), reading)

    async def _drop(self, uid, text):
        self.readings.pop(uid, None)
        try:
            await self.hub.upload_drop(uid)
        except Exception as err:  # noqa: BLE001 - the hub forgets it by itself within two hours
            self.log(f"[RA] could not drop an upload: {type(err).__name__}")
        return text, None

    async def _record_cost(self, cost):
        if not cost:
            return
        try:
            await self.hub.record({"eventKey": uuid.uuid4().hex, "source": "system", "outcome": "decided",
                                   "messageIds": [], "reason": "Read the owner's photos for HIRING.", "model": MODEL,
                                   "costUsd": round(cost, 5)})
        except Exception as err:  # noqa: BLE001 - the answer matters more than its bookkeeping
            self.log(f"[RA] could not record the photo reading's cost: {type(err).__name__}")
