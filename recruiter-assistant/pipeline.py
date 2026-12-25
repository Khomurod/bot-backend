"""Read, decide, record. Sending what the owner approved is outbox.py's job.

No Telethon and no Anthropic here: the reader, the brain and the hub are
handed in, so the tests drive this with fakes. Every rule below is from
docs/architecture/recruiter-assistant.md:

- Nothing is decided unless mode is 'shadow' or 'ask', not paused, and the schedule is
  open. Outside that, NO cursor moves, so nothing is lost: when the schedule
  opens (or the worker starts inside it) every chat is caught up from its
  cursor.
- A chat seen for the first time starts at its newest message: history is
  never answered.
- A chat is answered only when the newest message is not the owner's. If the
  owner already answered, the cursor just moves past it.
- In a group, only messages that reply to the owner or mention the owner are
  for the owner; the rest of a busy group costs nothing.
- At the daily limit no model is asked and the cursor stays, so the chat is
  handled when the money is back. The owner is told once a day.
- The model sees how the owner answered similar messages before (learner.py),
  when there are any; a decision without them is still a decision.
- Which model answers (one, or the cheapest-first cascade, and the trial) is
  asking.py / cascade.py; every model's answer passes the same guards here.
"""
import asyncio
import uuid
from collections import Counter

import catchup
import chat_finish
import chat_vision
import courtesy
import hiring_context
import decisions
import phones
import prefilter
import pricing
import prompts
import scanning
import schedule
from asking import Asker

HISTORY = 20
SCAN_LIMIT = 200


class Pipeline:
    def __init__(self, reader, brain, hub, *, clock=schedule.utcnow, log=print, new_key=None, learner=None):
        self.reader = reader
        self.brain = brain
        self.hub = hub
        self.learner = learner
        self.hiring_cards = hiring_context.HiringCards(reader)
        self.finisher = chat_finish.ChatFinish(self)
        self.clock = clock
        self.log = log
        self.new_key = new_key or (lambda: uuid.uuid4().hex)
        self.settings = {}
        self.cursors = {}
        self.folder_ids = set()
        self.scan_folder_ids = set()
        self.spent_today = 0.0
        self.was_open = False
        self.last_scan = {}
        self.last_event_at = None
        self.retry_chats = set()
        self.opened_now = set()
        self.notes = set()  # (chat, message) of safety_note.py: told to a recruiter, answers nothing
        self._locks = {}
        self.asker = Asker(brain, lambda: self.settings, self.charge, self.budget_ok)

    # ---- state --------------------------------------------------------------

    async def load(self):
        await self.refresh_settings()
        self.cursors = {str(k): int(v) for k, v in (await self.hub.cursors()).items()}

    async def refresh_settings(self):
        self.settings = await self.hub.settings() or {}
        self.spent_today = float(self.settings.get("spentTodayUsd") or 0)

    async def refresh_folder(self):
        """Re-read the owner's Telegram folders: a chat put in a folder is read within minutes."""
        folders = await self.reader.folders()
        self.folder_ids = set(folders.get(self.settings.get("watchFolderId"), {}).get("peers", set()))
        # Groups only: a person in the scan folder is a conversation, not a board of offers.
        scan = folders.get(self.settings.get("scanFolderId"), {}).get("peers", set())
        self.scan_folder_ids = {i for i in scan if i < 0}
        await self.start_new_chats()
        await self.report_telegram(folders)

    async def report_telegram(self, folders):
        """Tell the hub who is logged in and which folders exist, so the page can offer them by name."""
        summary = []
        for folder_id, f in sorted(folders.items()):
            peers = f.get("peers", set())
            summary.append({
                "id": folder_id, "title": f.get("title", ""),
                "groups": sum(1 for p in peers if p < 0), "people": sum(1 for p in peers if p > 0),
            })
        try:
            await self.hub.telegram_info({"me": self.reader.me_info(), "folders": summary})
        except Exception as err:  # noqa: BLE001 - the page's list can wait for the next refresh
            self.log(f"[RA] could not report the folders: {type(err).__name__}")

    async def start_new_chats(self):
        """Give every chat it reads a cursor before anything arrives (catchup.py).

        Otherwise the first message of a chat just added to the folder would be
        taken for history and never answered. A conversation chat starts after
        what still waits for the owner from the last two hours, which is then
        answered; a group to scan starts at its newest post.
        """
        watched = self.watched_ids()
        for chat_id in sorted(watched | set(self.scan_ids())):
            if str(chat_id) in self.cursors:
                continue
            try:
                if chat_id in watched and await self._start(chat_id):
                    self.retry_chats.add(chat_id)
                elif chat_id not in watched:
                    await self._advance(chat_id, await self.reader.newest_id(chat_id))
            except Exception as err:  # noqa: BLE001 - one unreadable chat must not stop the rest
                self.log(f"[RA] could not start chat {chat_id}: {type(err).__name__}")

    async def _start(self, chat_id):
        """Set a new conversation chat's cursor. @returns whether recent messages wait for an answer."""
        history = await self.reader.history(chat_id, HISTORY)
        if not history:
            return False
        cursor, waiting = catchup.start_point(history, self.clock())
        if cursor:
            await self.hub.advance_cursor(chat_id, cursor)
        # 0 = before the chat's first message (kept here only: the hub keeps real message ids).
        self.cursors[str(chat_id)] = int(cursor)
        return waiting

    def opened_ids(self):
        """The private chats it opened itself (migration 0124), read like the folder."""
        ids = set(self.opened_now)
        for x in self.settings.get("openedChatIds") or []:
            try:
                ids.add(int(x))
            except (TypeError, ValueError):
                pass
        return ids

    async def note_opened(self, chat_id, last_sent_id):
        """An opening message just went out: read the chat from now on, starting after it."""
        self.opened_now.add(int(chat_id))
        await self._advance(int(chat_id), int(last_sent_id or 0))

    def scan_ids(self):
        extra = {int(x) for x in self.settings.get("scanChatIds") or []}
        return sorted(extra | self.scan_folder_ids)

    def watched_ids(self):
        extra = {int(x) for x in self.settings.get("watchChatIds") or []}
        return (self.folder_ids | extra | self.opened_ids()) - set(self.scan_ids())

    def contact_ids(self):
        ids = set()
        for c in self.settings.get("contacts") or []:
            try:
                ids.add(int(c.get("chatId")))
            except (TypeError, ValueError, AttributeError):
                pass
        return ids

    def read_ids(self):
        """Every chat it reads (the owner's two folders and the single chats)."""
        return self.watched_ids() | set(self.scan_ids())

    def hiring_ids(self):
        try:
            return {int(self.settings.get("hiringChatId"))} if self.settings.get("hiringChatId") else set()
        except (TypeError, ValueError):
            return set()

    def note_hiring(self, chat_id):
        """True for a message in the HIRING chat; what the chats know of HIRING is then read again."""
        if chat_id not in self.hiring_ids():
            return False
        self.hiring_cards.forget()
        return True

    def allowed_ids(self):
        """Every chat it may write to: what it reads, the owner's contacts, and the HIRING chat."""
        return self.read_ids() | self.contact_ids() | self.hiring_ids()

    def check_recipients(self, decision, chat_id):
        """Turn contact names into chat ids, and refuse any recipient the owner did not allow.

        "@username" is resolved and checked again just before sending (outbox.py).
        """
        actions = decision.get("actions") or []
        if not actions:
            return decision
        names = {str(c.get("name", "")).strip().lower(): str(c.get("chatId")) for c in self.settings.get("contacts") or []}
        allowed = self.allowed_ids() | {int(chat_id)}
        refused = []
        for a in actions:
            to = names.get(a["to"].strip().lower(), a["to"].strip())
            a["to"] = to
            if not to.startswith("@") and not (to.lstrip("-").isdigit() and int(to) in allowed):
                refused.append(to)
            if a["type"] == "forward":
                source = names.get(a["from_chat"].strip().lower(), a["from_chat"].strip())
                a["from_chat"] = source
                if not (source.lstrip("-").isdigit() and int(source) in allowed):
                    refused.append(f"from {source}")
        if refused:
            held = decisions.ask_owner(
                f"Held back: it would write to a chat you have not allowed ({', '.join(refused[:3])}). {decision.get('reason', '')}".strip(),
                decision.get("messages"), actions)
            held["held_by"] = ["a chat you have not allowed"]
            return held
        return decision

    def active(self):
        # "ask" and "auto" decide exactly like "shadow"; the hub decides whether to ask
        # the owner (always in "ask", when not sure enough in "auto"), outbox.py sends.
        return self.settings.get("mode") in ("shadow", "ask", "auto") and not self.settings.get("paused")

    def open_now(self):
        return self.active() and schedule.is_open(self.clock(), self.settings.get("schedule"), self.settings.get("timezone"))

    def budget_ok(self):
        return pricing.budget_left(self.spent_today, self.settings.get("dailyBudgetUsd")) > 0

    def _limits(self):
        return {"max_cpm": self.settings.get("maxCpm") or 85, "max_fee_usd": self.settings.get("maxFeeUsd") or 0}

    def _lock(self, chat_id):
        return self._locks.setdefault(chat_id, asyncio.Lock())

    async def owner_wrote(self, chat_id, message_id):
        """The owner (or the assistant, sending) wrote in a chat it reads: the cursor moves past it, and the
        hub retires the chat's drafts that answer earlier messages. Never throws."""
        try:
            await self.hub.owner_answered(chat_id, message_id)
            key = str(chat_id)
            self.cursors[key] = max(int(self.cursors.get(key, 0)), int(message_id))
        except Exception as err:  # noqa: BLE001 - the next message moves the cursor anyway
            self.log(f"[RA] could not report the owner's answer in {chat_id}: {type(err).__name__}")

    async def _advance(self, chat_id, message_id):
        if not message_id:
            return
        key = str(chat_id)
        if self.cursors.get(key, -1) >= int(message_id):
            return
        await self.hub.advance_cursor(chat_id, message_id)
        self.cursors[key] = int(message_id)

    async def _record(self, source, chat_id, info, message_ids, outcome, decision=None, answer=None, cost=0.0, key=None):
        usage = (answer or {}).get("usage") or {}
        event = {
            "eventKey": key or self.new_key(),
            "mode": self.settings.get("mode") or "off",
            "source": source,
            "chatId": str(chat_id) if chat_id is not None else None,
            "chatTitle": (info or {}).get("title"),
            "messageIds": [str(i) for i in message_ids],
            "outcome": outcome,
            "action": (decision or {}).get("action"),
            "draft": {k: v for k, v in (decision or {}).items()
                      if k in ("messages", "actions", "message_id", "author_id", "held_by", "confidence", "tiers", "trial",
                               "driver", "post_key", "always_tell", "reply_type", "relay", "reply_to")
                      and v} or None,
            "reason": (decision or {}).get("reason"),
            "model": (answer or {}).get("model"),
            "inputTokens": usage.get("input_tokens", 0),
            "outputTokens": usage.get("output_tokens", 0),
            "cacheReadTokens": usage.get("cache_read_tokens", 0),
            "cacheWriteTokens": usage.get("cache_write_tokens", 0),
            "costUsd": cost,
        }
        self.last_event_at = self.clock().isoformat()
        return await self.hub.record(event)

    async def _budget_reached(self):
        day = schedule.local_date(self.clock(), self.settings.get("timezone"))
        reason = f"The daily limit of ${float(self.settings.get('dailyBudgetUsd') or 0):g} is reached; no model is asked until tomorrow."
        await self._record("system", None, None, [], "budget_reached", {"reason": reason}, key=f"budget:{day}")

    def charge(self, cost):
        self.spent_today += cost

    def _finalize_chat(self, answer, chat_id):
        if answer.get("problem"):
            return decisions.ask_owner(f"Not sure what to do: {answer['problem']}.")
        return self.check_recipients(decisions.finalize_chat(answer.get("text"), **self._limits()), chat_id)

    def _finalize_scan(self, answer, kept):
        if answer.get("problem"):
            return [], answer["problem"]
        try:
            return decisions.finalize_scan(answer.get("text"), [p.id for p in kept], **self._limits()), None
        except decisions.ParseError as err:
            return [], str(err)

    # ---- a conversation ---------------------------------------------------

    async def on_chat_quiet(self, chat_id):
        """The debouncer's handler: a watched chat has been quiet for a few seconds."""
        if chat_id in self.watched_ids():
            await self.handle_chat(chat_id, "chat")

    async def handle_chat(self, chat_id, source):
        async with self._lock(chat_id):
            await self._handle_chat(chat_id, source)

    async def _handle_chat(self, chat_id, source):
        if not self.open_now():
            return
        key = str(chat_id)
        if key not in self.cursors and not await self._start(chat_id):
            return
        # One read serves both: the last messages for the model, and which are new.
        history = await self.reader.history(chat_id, HISTORY)
        new = [m for m in history if m.id > self.cursors[key] and (chat_id, m.id) not in self.notes]
        if not new:
            return
        newest = new[-1]
        if newest.from_owner:
            await self.owner_wrote(chat_id, newest.id)
            return
        info = {**await self.reader.chat_info(chat_id), "id": chat_id}
        if not info.get("is_private"):
            owner_ids = {m.id for m in history if m.from_owner}
            if not any(m.mentions_owner or m.reply_to in owner_ids for m in new if not m.from_owner):
                await self._advance(chat_id, newest.id)
                return
        if not self.budget_ok():
            await self._budget_reached()
            return
        theirs = next((m for m in reversed(new) if not m.from_owner), newest)
        hiring_text = ""
        if info.get("is_private"):
            hiring_text = await self.hiring_cards.text(self.settings, theirs.sender_id, theirs.sender_username)
        user_text = chat_vision.with_pictures(prompts.chat_user_text(info, history, self._examples(chat_id, history), hiring_text),
                                              await chat_vision.blocks(self.reader, chat_id, new))
        answer, decision, cost, extra = await self.asker.chat(
            user_text, [m.text for m in new if not m.from_owner], lambda a: self._finalize_chat(a, chat_id))
        if decision is None:
            # The model could not be reached: nothing was paid; the next tick tries again.
            self.retry_chats.add(chat_id)
            self.log(f"[RA] chat {chat_id} postponed: {answer['problem']}")
            return
        decision, checked = await self.finisher.finish(decision, chat_id=chat_id, info=info, history=history, new=new,
                                                       theirs=theirs, hiring_text=hiring_text)
        await self._record(source, chat_id, info, [m.id for m in new], "decided", {**decision, **extra}, answer, cost + checked)
        await self._advance(chat_id, newest.id)

    def _examples(self, chat_id, history):
        if not self.learner:
            return ""
        try:
            return self.learner.similar_text(chat_id, history)
        except Exception as err:  # noqa: BLE001 - a decision without examples is still a decision
            self.log(f"[RA] past answers unavailable for chat {chat_id}: {type(err).__name__}")
            return ""

    # ---- a recruiter group, on the timer ----------------------------------

    async def scan_group(self, chat_id, source="scan"):
        async with self._lock(chat_id):
            await self._scan_group(chat_id, source)

    async def _scan_group(self, chat_id, source):
        if not self.open_now():
            return
        key = str(chat_id)
        if key not in self.cursors:
            await self._advance(chat_id, await self.reader.newest_id(chat_id))
            return
        posts = await self.reader.messages_after(chat_id, self.cursors[key], limit=SCAN_LIMIT)
        if not posts:
            return
        newest_id = posts[-1].id
        candidates = [p for p in posts if not p.from_owner and p.text.strip()]
        if not candidates:
            await self._advance(chat_id, newest_id)
            return
        s = self.settings
        dropped = Counter()
        kept = []
        for post in candidates:
            reasons = [prefilter.COMMENT] if prefilter.is_comment(post.text) else prefilter.reasons_to_drop(
                post.text, max_cpm=s.get("maxCpm") or 85, min_years=s.get("minExperienceYears") or 2,
                max_age=s.get("maxDriverAge") or 60, max_percent=s.get("maxPercentPay") or 0)
            if reasons:
                dropped.update(reasons)
            else:
                kept.append(post)
        info = await self.reader.chat_info(chat_id)
        summary = f"{len(candidates)} new posts; {len(candidates) - len(kept)} dropped by the rules"
        if dropped:
            summary += " (" + ", ".join(f"{reason}: {n}" for reason, n in dropped.most_common()) + ")"
        if not kept:
            await self._record(source, chat_id, info, [p.id for p in candidates], "filtered", {"reason": summary + "."})
            await self._advance(chat_id, newest_id)
            return
        if not self.budget_ok():
            await self._budget_reached()
            return
        replied = await self._replied(chat_id, kept)
        answer, result, cost, extra = await self.asker.scan(
            prompts.scan_user_text(info, kept, replied), lambda a: self._finalize_scan(a, kept))
        if result is None:
            # The model could not be reached: nothing was paid, so try again next time.
            self.log(f"[RA] scan of {chat_id} postponed: {answer['problem']}")
            return
        found, problem = result
        matches = [m for m in found if not m.get("unsure") and not m.get("stopped")]
        by_id = {p.id: p for p in kept}
        for match in matches:
            post = by_id[match["message_id"]]
            match["author_id"] = str(post.sender_id) if post.sender_id else None
            match["post_key"] = scanning.post_key(post.text)
            hold = await courtesy.opening_hold(self.reader, post, self.clock()) if match.get("action") == "reply" else None
            if hold:
                match["held_by"] = list(match.get("held_by") or []) + [hold]
            match, checked = await self.finisher.check_opening(match, post, info)
            await self._record(source, chat_id, info, [post.id], "decided", match, cost=checked)
        summary += f"; {len(kept)} read by the model" + scanning.summary_tail(found, matches, decisions.MIN_CONFIDENCE)
        if problem:
            summary += f" ({problem})"
        await self._record(source, chat_id, info, [p.id for p in kept], "decided",
                           {"action": "silent", "reason": summary + ".", **extra}, answer, cost)
        await self._advance(chat_id, newest_id)

    async def _replied(self, chat_id, kept):
        """The messages the posts reply to (scanning.py), by id; none when they cannot be read."""
        ids = scanning.replied_ids(kept)
        if not ids:
            return {}
        try:
            found = await self.reader.by_ids(chat_id, ids)
        except Exception as err:  # noqa: BLE001 - the posts are still judged, only without that context
            self.log(f"[RA] replied messages in {chat_id} not read: {type(err).__name__}")
            return {}
        return {m.id: m for m in found if m is not None}

    # ---- the clock -----------------------------------------------------------

    async def catch_up(self):
        for chat_id in sorted(self.watched_ids()):
            await self._safely(self.handle_chat(chat_id, "catch_up"), chat_id)
        for chat_id in self.scan_ids():
            await self._safely(self.scan_group(chat_id, "catch_up"), chat_id)
            self.last_scan[chat_id] = self.clock()

    async def tick(self):
        """Once a minute: fresh settings, catch up when the window opens, scans on their interval."""
        await self.refresh_settings()
        if self.settings.get("refreshTelegram"):
            # The owner pressed "Refresh" on the page (or changed a folder): read the folders now.
            await self._safely(self.refresh_folder(), "folders")
        now_open = self.open_now()
        if now_open and not self.was_open:
            self.was_open = True
            await self.catch_up()
            return
        self.was_open = now_open
        if not now_open:
            return
        # A chat that became one it reads since the last folder pass (one it opened): start it now.
        self.retry_chats |= {c for c in self.watched_ids() if str(c) not in self.cursors}
        for chat_id in sorted(self.retry_chats):
            self.retry_chats.discard(chat_id)
            await self._safely(self.handle_chat(chat_id, "chat"), chat_id)
        interval = int(self.settings.get("scanIntervalMinutes") or 30) * 60
        now = self.clock()
        for chat_id in self.scan_ids():
            last = self.last_scan.get(chat_id)
            if last is None or (now - last).total_seconds() >= interval:
                self.last_scan[chat_id] = now
                await self._safely(self.scan_group(chat_id), chat_id)

    async def _safely(self, coroutine, chat_id):
        try:
            await coroutine
        except Exception as err:  # noqa: BLE001 - one chat's failure must not stop the rest
            self.log(f"[RA] chat {chat_id} failed: {type(err).__name__}: {err}")

    def status(self):
        return {
            "mode": self.settings.get("mode"),
            "paused": bool(self.settings.get("paused")),
            "open": self.was_open,
            "watchedChats": len(self.watched_ids()),
            "scanChats": len(self.scan_ids()),
            "spentTodayUsd": round(self.spent_today, 4),
            "lastEventAt": self.last_event_at,
        }
