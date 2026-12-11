"""The owner's own past answers: found in a chat, and the similar ones picked. Pure.

docs/architecture/recruiter-assistant.md → Learning. learner.py does the
reading and the hub keeps the pairs; this file only decides:

- mine_pairs: in one chat's messages (oldest first), every run of the owner's
  messages that answers a run of somebody else's becomes one pair "they wrote
  → the owner answered". Not a pair: an answer that includes a message the
  assistant itself sent (`exclude`), a forwarded message (not the owner's
  words), an answer more than a day after what it answers, a message from the
  last few minutes (the assistant may not have reported it yet), and, in a
  group, an answer that does not reply to a message.
- Index.top: the pairs whose recruiter side shares the most telling words with
  the new message (rare words count more), at least two of them.
"""
import math
import re
from collections import Counter
from datetime import timedelta

MAX_GAP = timedelta(hours=24)
FRESH = timedelta(minutes=15)
MAX_TEXT = 1000
RUN = 4

WORD = re.compile(r"[^\W_]+(?:[.,][0-9]+)?", re.UNICODE)
STOP = set("""
a an the and or but if of to in on at for from by with as is are was were be been it its this that these those
i you he she we they me him her us them my your his our their do does did not no yes so just can will would
there here what who how when where which hi hello ok okay pls please thanks thank
и в во на с со к ко по о об от до за из у а но да нет не ни же ли бы то это как что кто где когда
я ты он она мы вы они мне тебе его ее её нам вам их мой твой наш ваш так уже еще ещё вот привет спасибо
""".split())


def _body(message):
    text = (message.text or "").strip()
    if message.media:
        text = f"[{message.media}] {text}".strip()
    return text


def _key(chat_id, message_id):
    return f"{chat_id}:{message_id}"


def _runs(messages):
    runs = []
    for m in messages:
        if runs and runs[-1][0] == m.from_owner:
            runs[-1][1].append(m)
        else:
            runs.append((m.from_owner, [m]))
    return runs


def mine_pairs(chat_id, messages, exclude, now):
    """One chat's messages, oldest first → pairs for the hub."""
    private = int(chat_id) > 0
    runs = _runs(messages)
    pairs = []
    for i in range(1, len(runs)):
        is_owner, answer = runs[i]
        if not is_owner:
            continue
        before = runs[i - 1][1]
        first = answer[0]
        if any(_key(chat_id, m.id) in exclude or getattr(m, "forwarded", False) for m in answer):
            continue
        if first.date is None or (now is not None and first.date > now - FRESH):
            continue
        target = next((m for m in before if first.reply_to and m.id == first.reply_to), None)
        said = [target] if target else ([] if not private else before[-RUN:])
        if not said or said[-1].date is None or first.date - said[-1].date > MAX_GAP:
            continue
        theirs = "\n".join(t for t in (_body(m) for m in said) if t)
        reply = "\n".join(t for t in ((m.text or "").strip() for m in answer[:RUN]) if t)
        if not theirs or not reply:
            continue
        pairs.append({
            "chatId": str(chat_id),
            "ownerMessageId": str(first.id),
            "saidAt": first.date.isoformat(),
            "recruiterText": theirs[-MAX_TEXT:],
            "ownerReply": reply[:MAX_TEXT],
        })
    return pairs


# Uzbek is written with o' / o‘ / oʻ / o` alike ("to'g'ri", "to‘g‘ri", "togri"): the marks inside a word go.
UZ_MARKS = re.compile(r"(?<=\w)['‘’ʻʼ`](?=\w)")


def tokens(text):
    found = set()
    for word in WORD.findall(UZ_MARKS.sub("", str(text or "").lower())):
        if len(word) >= 2 and word not in STOP:
            found.add(word)
    return found


class Index:
    """The stored pairs, searchable by the words of a new message."""

    def __init__(self, examples):
        self.items = [(e, tokens(e.get("recruiterText"))) for e in examples or []]
        counts = Counter(t for _, words in self.items for t in words)
        n = max(1, len(self.items))
        self.idf = {t: math.log(1 + n / c) for t, c in counts.items()}

    def __len__(self):
        return len(self.items)

    def _weight(self, words):
        return math.sqrt(sum(self.idf.get(t, 0.0) ** 2 for t in words)) or 1.0

    def top(self, query, k=4, keep=lambda e: True):
        wanted = tokens(query)
        if not wanted:
            return []
        q_weight = self._weight(wanted)
        scored = []
        for e, words in self.items:
            shared = wanted & words
            if len(shared) < 2 or not keep(e):
                continue
            score = sum(self.idf[t] ** 2 for t in shared) / (q_weight * self._weight(words))
            scored.append((score, str(e.get("saidAt") or ""), e))
        scored.sort(key=lambda s: (s[0], s[1]), reverse=True)
        return [e for _, _, e in scored[:k]]
