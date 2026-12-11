"""The owner's words on drafts waiting for ✅ and on messages the app sent (11 December 2026).

docs/architecture/recruiter-assistant-talk.md. The owner's chat (commands.py) reads the words and
names the drafts or messages by the ids STATE gave it; this checks them and acts. No Telethon here:
nothing is sent from this file.

- Drafts ("send the April draft", "skip all old drafts", "change it to: …, then send"): only drafts
  still waiting. The words must name exact drafts: when they fit several and the owner did not say
  "all", or fit none, the owner is asked which one (buttons). The owner's words count as the owner's
  ✅: the hub moves the drafts only for the owner's message being answered now. A rewritten draft
  goes through the guards and the pre-send check again first; if either stops it, it keeps waiting.
- Messages the app itself sent ("edit the last message to Dayana to …", "delete what you sent to
  Kevin"): only refs from STATE.sentByApp, which the hub took from its own records of what the app
  sent, never a message the owner typed. Each is read again from Telegram (it must be there and be
  the account's own; an edit within Telegram's 48 hours). An edit goes through the guards and the
  pre-send check. Then a preview (now → new, or "will delete") waits for ✅ in the Wenze bot; the
  outbox does it only after that ✅.
"""
import uuid
from datetime import datetime, timedelta, timezone

import guards
import prompts

DRAFT_KINDS = ("send_drafts", "skip_drafts", "edit_draft")
SENT_KINDS = ("edit_sent", "delete_sent")
EDIT_WITHIN = timedelta(hours=47)  # Telegram lets an account edit its own message for 48 hours
MAX_TEXT = 300
MAX_DELETE = 10


def _clean(texts, n=3):
    out = [" ".join(str(t or "").split())[:MAX_TEXT] for t in texts or []]
    return [t for t in out if t][:n]


def _when(value):
    return str(value or "")[11:16] or "?"


class OwnerActs:
    def __init__(self, reader, hub, settings_of, presend_of, limits_of, *, log=print,
                 clock=lambda: datetime.now(timezone.utc)):
        self.reader = reader
        self.hub = hub
        self.settings_of = settings_of
        self.presend_of = presend_of
        self.limits_of = limits_of
        self.log = log
        self.clock = clock

    async def run(self, act, context, *, owner_message_id, command):
        """@returns (words for the owner, choices or None)."""
        kind = act.get("kind")
        settings = self.settings_of()
        sends = kind != "skip_drafts"
        if sends and (settings.get("mode") not in ("ask", "auto") or settings.get("paused")):
            return "That needs the assistant in Ask me first or Auto, not paused.", None
        if kind in DRAFT_KINDS:
            return await self._drafts(kind, act, context, owner_message_id)
        if kind in SENT_KINDS:
            return await self._sent(kind, act, context, command)
        return "I did not understand what to do with it; please say it again.", None

    # ---- drafts waiting for ✅ ---------------------------------------------

    @staticmethod
    def _label(d):
        words = " / ".join(d.get("messages") or []) or ("HIRING post" if d.get("hiring") else d.get("action") or "")
        return f"{d.get('chat') or 'a chat'}, {_when(d.get('since'))}: {words}"[:80]

    def _which(self, candidates, what):
        lines = "\n".join(f"- {self._label(d)}" for d in candidates[:5])
        choices = [{"label": self._label(d), "value": f"{what} {d['id']}"} for d in candidates[:5]]
        return f"Which draft do you mean?\n{lines}", (choices if len(choices) >= 2 else None)

    async def _drafts(self, kind, act, context, owner_message_id):
        waiting = {str(d["id"]): d for d in context.get("waitingDrafts") or []}
        if not waiting:
            return "No draft is waiting for ✅ right now.", None
        named = [waiting[str(i)] for i in act.get("ids") or [] if str(i) in waiting]
        one_only = kind == "edit_draft" or (kind == "send_drafts" and not act.get("all"))
        if act.get("unsure") or not named or (one_only and len(named) != 1):
            return self._which(named if len(named) >= 2 else list(waiting.values()), "the draft")
        messages = []
        if kind == "edit_draft":
            draft = named[0]
            messages = _clean(act.get("messages"))
            if not messages:
                return "What should the draft say? Nothing was sent.", None
            stopped = await self._checked(messages, draft.get("chatId"), draft.get("chat"), "the owner rewrote this draft")
            if stopped:
                return f"Not sent: {stopped}. The draft still waits.", None
        op = {"send_drafts": "send", "skip_drafts": "skip", "edit_draft": "edit_send"}[kind]
        try:
            out = await self.hub.owner_drafts(owner_message_id, op, [d["id"] for d in named], messages)
        except Exception as err:  # noqa: BLE001 - nothing moved; the owner is told
            self.log(f"[RA] the owner's draft command was refused: {type(err).__name__}")
            return "The server refused that, so nothing was sent or skipped.", None
        return self._results(out.get("results") or []), None

    @staticmethod
    def _results(results):
        words = {"approved": "Sending", "skipped": "Skipped", "expired": "Too old, not sent"}
        lines = [f"{words.get(r.get('result'), str(r.get('result') or '').capitalize())}: "
                 f"{r.get('chat') or 'a chat'} (draft #{r.get('id')})" for r in results]
        return "\n".join(lines) or "Nothing was waiting."

    # ---- messages the app sent ---------------------------------------------

    async def _sent(self, kind, act, context, command):
        sent = {str(s["ref"]): s for s in context.get("sentByApp") or []}
        refs = [str(r) for r in act.get("ids") or [] if str(r) in sent]
        if not sent:
            return "I have sent nothing in the last two days that I could change.", None
        if act.get("unsure") or not refs or (kind == "edit_sent" and len(refs) != 1):
            items = [sent[r] for r in refs] if len(refs) >= 2 else list(sent.values())
            choices = [{"label": f"{s['chat']}, {_when(s.get('sentAt'))}: {s.get('words') or ''}"[:80],
                        "value": f"the message {s['ref']}"} for s in items[:5]]
            lines = "\n".join(f"- {c['label']}" for c in choices)
            return f"Which message do you mean?\n{lines}", (choices if len(choices) >= 2 else None)
        chats = {r.split(":")[0] for r in refs}
        if len(chats) != 1 or len(refs) > MAX_DELETE:
            return "One chat at a time, please (at most 10 messages).", None
        chat_id = int(chats.pop())
        ids = [int(r.split(":")[1]) for r in refs]
        found = await self.reader.by_ids(chat_id, ids)
        if any(m is None for m in found):
            return "That message is not in the chat any more, so there is nothing to change.", None
        if any(not m.from_owner for m in found):
            return "That is not a message from your account; I change only what I sent.", None
        title = sent[refs[0]].get("chat") or str(chat_id)
        draft = {"sent_ids": ids, "old": [str(m.text or "")[:500] for m in found], "command": str(command or "")[:500]}
        if kind == "edit_sent":
            if found[0].date and self.clock() - found[0].date > EDIT_WITHIN:
                return "Too old to edit: Telegram allows it for 48 hours. You could delete it instead.", None
            new = _clean(act.get("messages"), 1)
            if not new:
                return "What should the message say? Nothing was changed.", None
            stopped = await self._checked(new, chat_id, title, "the owner's correction of a message already sent")
            if stopped:
                return f"Not changed: {stopped}.", None
            draft["messages"] = new
        event = {"eventKey": uuid.uuid4().hex, "source": "command", "chatId": str(chat_id), "chatTitle": title,
                 "messageIds": [], "outcome": "decided", "action": kind, "draft": draft,
                 "reason": "Your command."}
        try:
            result = await self.hub.record(event)
        except Exception as err:  # noqa: BLE001 - e.g. the hub found it is not a message the app sent
            self.log(f"[RA] the owner's fix was refused: {type(err).__name__}")
            return "The server refused it (it changes only messages I sent), so nothing will change.", None
        if result.get("notified"):
            verb = "edit" if kind == "edit_sent" else "delete"
            return f"The preview is in the Wenze bot: press ✅ there to {verb} it.", None
        return "I could not show you the preview in the Wenze bot, so nothing will change.", None

    async def _checked(self, messages, chat_id, title, note):
        """Why the guards or the pre-send check stop these words, or None."""
        held = guards.problems(messages, **self.limits_of())
        if held:
            return "; ".join(held)
        lines = ""
        try:
            lines = "\n".join(prompts._line(m) for m in await self.reader.history(int(chat_id), 15))
        except Exception:  # noqa: BLE001 - the check still reads the words themselves
            pass
        decision = {"action": "reply", "messages": list(messages), "actions": [], "held_by": [], "reason": ""}
        checked, _cost = await self.presend_of().check(decision, to=title or str(chat_id), chat_lines=lines, note=note)
        flags = [h for h in checked.get("held_by") or [] if str(h).startswith("pre-send")]
        return f"the pre-send check stopped it ({'; '.join(flags)})" if flags else None
