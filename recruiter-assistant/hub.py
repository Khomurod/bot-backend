"""The worker's only way to keep anything: the hub's internal routes.

Like the leads worker, this process has no database access. Settings,
cursors and decisions go through /api/internal/recruiter-assistant/* on
127.0.0.1, with the token the hub generated when it spawned this process.
Standard library only (urllib in a thread), so nothing here needs installing.
"""
import base64
import asyncio
import json
import urllib.error
import urllib.request

PREFIX = "/api/internal/recruiter-assistant"


class HubError(Exception):
    pass


class Hub:
    def __init__(self, base_url, token, timeout=15):
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _call(self, method, path, body=None, timeout=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            f"{self.base_url}{PREFIX}{path}",
            data=data,
            method=method,
            headers={"Content-Type": "application/json", "X-RA-Token": self.token},
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout or self.timeout) as response:  # noqa: S310 - loopback only
                raw = response.read().decode("utf-8")
        except urllib.error.HTTPError as err:
            raise HubError(f"{method} {path} answered {err.code}") from None
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            raise HubError(f"{method} {path} failed: {type(err).__name__}") from None
        return json.loads(raw) if raw else {}

    async def _request(self, method, path, body=None, attempts=1, timeout=None):
        last = None
        for attempt in range(attempts):
            try:
                return await asyncio.to_thread(self._call, method, path, body, timeout)
            except HubError as err:
                last = err
                if attempt + 1 < attempts:
                    await asyncio.sleep(2 * (attempt + 1))
        raise last

    async def settings(self):
        return await self._request("GET", "/settings", attempts=2)

    async def cursors(self):
        return (await self._request("GET", "/cursors", attempts=2)).get("cursors", {})

    async def advance_cursor(self, chat_id, message_id):
        out = await self._request("PUT", "/cursors", {"chatId": str(chat_id), "lastMessageId": str(message_id)}, attempts=3)
        return out.get("lastMessageId")

    async def owner_answered(self, chat_id, message_id):
        """The owner wrote the chat's newest message: the cursor moves to it and the hub retires the chat's
        drafts that answer earlier messages (9 December 2026: they were still reminded, and could be sent)."""
        body = {"chatId": str(chat_id), "lastMessageId": str(message_id), "ownerAnswered": True}
        out = await self._request("PUT", "/cursors", body, attempts=3)
        return out.get("lastMessageId")

    async def record(self, event):
        # Safe to retry: the hub stores each event_key once.
        return await self._request("POST", "/events", event, attempts=3)

    async def approved(self):
        """Stage 3: drafts the owner approved, each claimed for this worker once."""
        return (await self._request("GET", "/approved")).get("items", [])

    async def result(self, event_id, outcome, error=None, sent=None):
        # Safe to retry: only a draft still being sent moves. `sent` = the messages it put in
        # Telegram, so they are never learned from as the owner's own answers.
        body = {"outcome": outcome, "error": error, "sent": sent or []}
        return await self._request("POST", f"/events/{int(event_id)}/result", body, attempts=3)

    async def inbox(self, wait=25):
        """The owner's new words; the hub holds the request up to `wait` seconds until one arrives."""
        return await self._request("GET", f"/inbox?wait={int(wait)}", timeout=int(wait) + 15)

    async def answer(self, message_id, text, change, choices=None):
        body = {"text": text, "change": change, "choices": choices or None}
        return await self._request("POST", f"/chat/{int(message_id)}/answer", body, attempts=3)

    async def examples(self):
        """Learning: the owner's past answers kept so far, and the messages never to learn from."""
        return await self._request("GET", "/examples", attempts=2, timeout=60)

    async def add_examples(self, pairs):
        # Safe to retry: the hub keeps each answer message once.
        return await self._request("POST", "/examples", {"pairs": pairs}, attempts=3)

    async def hiring_source(self, card_id):
        """Where the app built the HIRING post `card_id`: {chatId, messageIds} or None (safety_relay.py)."""
        return (await self._request("GET", f"/hiring-source?card={int(card_id)}", attempts=2)).get("source")

    async def owner_drafts(self, owner_message_id, op, ids, messages=()):
        """The owner's words on waiting drafts (owner_acts.py): send, skip or edit-and-send. Not retried: the
        hub moves each draft once, and only for the owner's message being answered now."""
        body = {"ownerMessageId": str(owner_message_id), "op": op, "ids": [str(i) for i in ids], "messages": list(messages)}
        return await self._request("POST", "/drafts", body)

    async def upload_file(self, upload_id, n):
        """One photo the owner gave it ({mime, data: bytes}, memory only), or None when it is gone."""
        try:
            got = await self._request("GET", f"/uploads/{upload_id}/{int(n)}", attempts=2, timeout=60)
        except HubError as err:
            if "404" in str(err):
                return None
            raise
        return {"mime": got["mime"], "data": base64.b64decode(got["data"])}

    async def upload_asking(self, upload_id):
        return await self._request("POST", f"/uploads/{upload_id}/asking", {})

    async def upload_drop(self, upload_id):
        return await self._request("POST", f"/uploads/{upload_id}/drop", {})

    async def report(self):
        """The day so far: sent, waiting for ✅, "Needs you", HIRING posts, Safety's answers (lookup.py)."""
        return await self._request("GET", "/report", attempts=2)

    async def digest(self):
        """Whether this week's digest is due, and the week's corrections and answers (weekly.py)."""
        return await self._request("GET", "/digest", attempts=2, timeout=60)

    async def digest_done(self, week_start, patterns):
        # Safe to retry: the hub makes each week's digest once.
        return await self._request("POST", "/digest", {"weekStart": week_start, "patterns": patterns}, attempts=3)

    async def replay_job(self):
        """A paid replay a super admin queued (live_replay.py): {job: {...}} or {job: None}."""
        return await self._request("GET", "/replay", attempts=2, timeout=60)

    async def replay_done(self, replay_id, results, cost_usd, error=None):
        body = {"results": results, "costUsd": round(float(cost_usd), 4), "error": error}
        return await self._request("POST", f"/replay/{int(replay_id)}", body, attempts=3, timeout=60)

    async def telegram_info(self, info):
        return await self._request("POST", "/telegram-info", info)

    async def heartbeat(self, status):
        return await self._request("POST", "/heartbeat", status)
