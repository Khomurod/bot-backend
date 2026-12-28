"""Replay real cases through the code, without a model, and say which ones changed.

    python replay.py CASES.json

The cases come from real chats, so they live in a private file, never in this repository.
Each case gives what came in (posts or a chat) and, where a model answered, what it answered
that day; the code then has to reach the expected result. Any case that fails stops a merge
(docs/architecture/recruiter-assistant-scans.md → Regression cases). A case marked
"model_only" checks the model itself; it is listed here and run where the model key is.

Kinds:
- "prefilter": {"text", "expect": {"dropped": bool, "reason": "words in the reason"}}
- "scan": {"posts": [msg], "earlier": [msg], "author_chats": {"id": [msg]}, "model": {"matches": [...]},
           "expect": {"model_called": bool, "offered": [id], "held": [id], "summary_has": "words"}}
- "chat": {"history": [msg], "owner_says_bro": bool, "model": {...},
           "expect": {"action": "...", "messages_have": ["..."], "messages_lack": ["..."], "prompt_has": ["..."]}}
- "opener": {"post": msg, "group": int, "author_chat": [msg], "expect": {"sent": bool, "why_has": "..."}}
- "reply": {"history": [msg], "answers": [id], "messages": ["..."], "expect": {"outcome": "sent" | "stale"}}
  (an approved reply, given the chat as it is when the worker sends it)
A msg is {"id", "text", "owner", "sender_id", "sender", "reply_to", "forwarded", "forwarded_from", "media"}.
"""
import asyncio
import json
import sys
from datetime import datetime, timedelta, timezone

import pipeline as pl
import prefilter
from chat_message import ChatMessage
from outbox import Outbox

NOW = datetime(2026, 12, 9, 15, 0, tzinfo=timezone.utc)   # inside the default working hours
GROUP = -100700
CHAT = 700


def _msg(m, chat):
    return ChatMessage(
        id=int(m["id"]), chat_id=chat, text=str(m.get("text") or ""), from_owner=bool(m.get("owner")),
        sender_id=None if m.get("owner") else int(m.get("sender_id") or 900), sender_name=m.get("sender") or "",
        date=NOW - timedelta(minutes=int(m.get("minutes_ago") or 1)), media=m.get("media") or "",
        reply_to=m.get("reply_to"), forwarded=bool(m.get("forwarded")), forwarded_from=m.get("forwarded_from") or "",
        sender_username=m.get("username") or "")


class Reader:
    def __init__(self, chats, private=()):
        self.chats, self.private = chats, set(private)

    async def folders(self):
        return {}

    def me_info(self):
        return {"id": 1, "name": "Owner", "username": None}

    async def chat_info(self, chat_id):
        return {"title": "case", "is_private": chat_id in self.private}

    async def newest_id(self, chat_id):
        return max((m.id for m in self.chats.get(chat_id, [])), default=0)

    async def posts_after(self, chat_id, min_id, since):
        return [m for m in self.chats.get(chat_id, []) if m.id > min_id and (m.date is None or m.date >= since)]

    async def history(self, chat_id, limit=20):
        return self.chats.get(int(chat_id), [])[-limit:]

    async def by_ids(self, chat_id, ids):
        known = {m.id: m for m in self.chats.get(chat_id, [])}
        return [known.get(int(i)) for i in ids]

    async def search(self, chat_id, query, limit=30):
        return [m for m in self.chats.get(int(chat_id), []) if query.lower() in (m.text or "").lower()][-limit:]


class Brain:
    def __init__(self, answer):
        self.text, self.calls = json.dumps(answer or {}), []

    async def decide_chat(self, model, system, user_text):
        self.calls.append(user_text)
        return {"text": self.text, "problem": None, "usage": {"input_tokens": 1, "output_tokens": 1}, "model": model}

    pick_posts = decide_chat


class Hub:
    def __init__(self, settings):
        self.s = {"mode": "shadow", "paused": False, "timezone": "America/Chicago", "model": "claude-sonnet-5-5",
                  "dailyBudgetUsd": 5, "rulesText": "rules", "maxCpm": 85, "minExperienceYears": 2, "maxDriverAge": 60,
                  "maxPercentPay": 30, "maxFeeUsd": 0, "spentTodayUsd": 0, "scanIntervalMinutes": 30,
                  "schedule": {d: {"from": "06:00", "to": "21:00"} for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")},
                  "watchChatIds": [str(CHAT)], "scanChatIds": [str(GROUP)], **(settings or {})}
        self.cursor_store, self.events = {}, []

    async def settings(self):
        return dict(self.s)

    async def cursors(self):
        return dict(self.cursor_store)

    async def advance_cursor(self, chat_id, message_id):
        self.cursor_store[str(chat_id)] = max(int(message_id), int(self.cursor_store.get(str(chat_id), 0)))

    async def owner_answered(self, chat_id, message_id):
        await self.advance_cursor(chat_id, message_id)

    async def record(self, event):
        self.events.append(event)
        return {"inserted": True}

    async def telegram_info(self, info):
        pass


def _check(problems, label, ok):
    if not ok:
        problems.append(label)


async def _pipeline(case, chats, private=()):
    reader, hub, brain = Reader(chats, private), Hub(case.get("settings")), Brain(case.get("model"))
    p = pl.Pipeline(reader, brain, hub, clock=lambda: NOW, log=lambda *_: None)
    await p.load()
    return p, hub, brain


async def run_scan(case):
    posts = [_msg(m, GROUP) for m in case.get("posts", [])]
    earlier = [_msg(m, GROUP) for m in case.get("earlier", [])]
    chats = {GROUP: sorted(earlier + posts, key=lambda m: m.id)}
    for author, msgs in (case.get("author_chats") or {}).items():
        chats[int(author)] = [_msg(m, int(author)) for m in msgs]
    p, hub, brain = await _pipeline(case, chats)
    hub.cursor_store[str(GROUP)] = min((m.id for m in posts), default=1) - 1
    await p.load()
    await p.scan_group(GROUP)
    exp, problems = case.get("expect", {}), []
    picks = [e for e in hub.events if e.get("action") in ("reply", "ask_owner") and (e.get("draft") or {}).get("message_id")]
    offered = sorted(e["draft"]["message_id"] for e in picks)
    held = sorted(e["draft"]["message_id"] for e in picks if e["draft"].get("held_by"))
    summary = " ".join(e.get("reason") or "" for e in hub.events if e.get("action") in ("silent", None))
    if "model_called" in exp:
        _check(problems, f"model called: {bool(brain.calls)}", bool(brain.calls) == exp["model_called"])
    if "offered" in exp:
        _check(problems, f"offered {offered}", offered == sorted(exp["offered"]))
    if "held" in exp:
        _check(problems, f"held {held}", held == sorted(exp["held"]))
    if exp.get("summary_has"):
        _check(problems, f"summary: {summary[:200]}", exp["summary_has"] in summary)
    return problems


async def run_chat(case):
    history = [_msg(m, CHAT) for m in case.get("history", [])]
    p, hub, brain = await _pipeline(case, {CHAT: history}, private={CHAT})
    hub.cursor_store[str(CHAT)] = max((m.id for m in history if m.from_owner), default=0)
    await p.load()
    await p.handle_chat(CHAT, "chat")
    exp, problems = case.get("expect", {}), []
    decided = [e for e in hub.events if e.get("chatId") == str(CHAT)]
    if not decided:
        return ["no decision"]
    e = decided[-1]
    text = " | ".join((e.get("draft") or {}).get("messages") or [])
    if exp.get("action"):
        _check(problems, f"action {e.get('action')}", e.get("action") == exp["action"])
    for words in exp.get("messages_have", []):
        _check(problems, f"messages lack {words!r}: {text}", words.lower() in text.lower())
    for words in exp.get("messages_lack", []):
        _check(problems, f"messages have {words!r}: {text}", words.lower() not in text.lower())
    for words in exp.get("prompt_has", []):
        _check(problems, f"prompt lacks {words!r}", bool(brain.calls) and words in brain.calls[-1])
    return problems


async def run_opener(case):
    author = int(case["post"].get("sender_id") or 900)
    chats = {GROUP: [_msg(case["post"], GROUP)], author: [_msg(m, author) for m in case.get("author_chat", [])]}
    reader, results = Reader(chats), []

    class NothingSent:  # the outbox is replayed; nothing reaches Telegram
        async def opener(self, group_id, post_id, messages):
            return [1]

    class OneHub:
        async def approved(self):
            return [{"id": "1", "action": "reply", "chatId": str(GROUP), "messageIds": [str(case["post"]["id"])],
                     "draft": {"messages": ["Hello"], "message_id": int(case["post"]["id"]), "author_id": str(author)}}]

        async def result(self, event_id, outcome, error=None, sent=None):
            results.append((outcome, error or ""))

    await Outbox(reader, NothingSent(), OneHub(), log=lambda *_: None, clock=lambda: NOW).run_once()
    exp, problems = case.get("expect", {}), []
    outcome, why = results[0]
    _check(problems, f"outcome {outcome}", (outcome == "sent") == bool(exp.get("sent")))
    if exp.get("why_has"):
        _check(problems, f"why: {why}", exp["why_has"] in why)
    return problems


async def run_reply(case):
    history = [_msg(m, CHAT) for m in case.get("history", [])]
    results, sent = [], []

    class NothingSent:  # the outbox is replayed; nothing reaches Telegram
        async def reply(self, chat_id, messages, reply_to=None):
            sent.append(messages)
            return [1]

    class OneHub:
        async def approved(self):
            return [{"id": "1", "action": "reply", "chatId": str(CHAT), "messageIds": [str(i) for i in case.get("answers", [])],
                     "draft": {"messages": case.get("messages") or ["checking"]}}]

        async def result(self, event_id, outcome, error=None, sent_ids=None):
            results.append(outcome)

    await Outbox(Reader({CHAT: history}), NothingSent(), OneHub(), log=lambda *_: None, clock=lambda: NOW).run_once()
    want = case.get("expect", {}).get("outcome")
    return [] if results and results[0] == want else [f"outcome {results[:1]} (sent {sent})"]


def run_prefilter(case):
    s = case.get("settings") or {}
    reasons = [prefilter.COMMENT] if prefilter.is_comment(case["text"]) else prefilter.reasons_to_drop(
        case["text"], max_cpm=s.get("maxCpm", 85), min_years=s.get("minExperienceYears", 2),
        max_age=s.get("maxDriverAge", 60), max_percent=s.get("maxPercentPay", 30))
    exp, problems = case.get("expect", {}), []
    _check(problems, f"reasons {reasons}", bool(reasons) == bool(exp.get("dropped")))
    if exp.get("reason"):
        _check(problems, f"reasons {reasons}", any(exp["reason"] in r for r in reasons))
    return problems


RUNNERS = {"scan": run_scan, "chat": run_chat, "opener": run_opener, "reply": run_reply}


def replay(cases):
    """[(case id, "pass" | "fail" | "model only", problems)] for every case."""
    out = []
    for case in cases:
        if case.get("model_only"):
            out.append((case["id"], "model only", []))
            continue
        kind = case.get("kind")
        if kind == "prefilter":
            problems = run_prefilter(case)
        elif kind in RUNNERS:
            problems = asyncio.run(RUNNERS[kind](case))
        else:
            problems = [f"unknown kind {kind!r}"]
        out.append((case["id"], "fail" if problems else "pass", problems))
    return out


def main(path):
    with open(path, encoding="utf-8") as f:
        cases = json.load(f)["cases"]
    results = replay(cases)
    for case_id, verdict, problems in results:
        print(f"{verdict.upper():10} {case_id}" + (f"  <- {'; '.join(problems)}" if problems else ""))
    failed = sum(1 for _, verdict, _ in results if verdict == "fail")
    counts = {v: sum(1 for _, x, _ in results if x == v) for v in ("pass", "fail", "model only")}
    print(f"{counts['pass']} pass, {counts['fail']} fail, {counts['model only']} model only")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
