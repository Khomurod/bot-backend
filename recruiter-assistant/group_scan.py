"""One pass over a recruiter group: every new post, judged once.

28 December 2026: a pass read only the newest 200 messages, and between two passes four hours apart
up to 442 came in one group. The older ones were stepped over and nobody was told (about 24% of two
groups' messages on 22-23 December). The tests did not see it: their fake Telegram gave the oldest
200, the real one gives the newest. Now a pass reads everything since the last one, up to a day back
(an older offer is gone), and the cursor moves only when the posts were judged:

- the model could not be reached: False, and the pipeline makes the pass again in ten minutes;
- its answer could not be read (cut off, refused): the same, and after three such answers in a row
  the posts are given up and the owner is told which group and how many.
"""
from collections import Counter
from datetime import timedelta

import courtesy
import decisions
import prefilter
import prompts
import scanning

POSTS_WITHIN = timedelta(hours=24)
UNREADABLE_TRIES = 3


class GroupScan:
    def __init__(self, pipeline):
        self.p = pipeline
        self.unreadable = Counter()

    async def run(self, chat_id, source):
        """@returns whether the pass is done; False = the same posts are still to be judged."""
        p, key = self.p, str(chat_id)
        if not p.open_now():
            return True
        if key not in p.cursors:
            await p._advance(chat_id, await p.reader.newest_id(chat_id))
            return True
        posts = await p.reader.posts_after(chat_id, p.cursors[key], p.clock() - POSTS_WITHIN)
        if not posts:
            return True
        newest_id = posts[-1].id
        candidates = [x for x in posts if not x.from_owner and x.text.strip()]
        if not candidates:
            await p._advance(chat_id, newest_id)
            return True
        kept, summary = self._by_rules(candidates)
        info = await p.reader.chat_info(chat_id)
        if not kept:
            await p._record(source, chat_id, info, [x.id for x in candidates], "filtered", {"reason": summary + "."})
            await p._advance(chat_id, newest_id)
            return True
        if not p.budget_ok():
            await p._budget_reached()
            return True
        replied = await self._replied(chat_id, kept)
        answer, result, cost, extra = await p.asker.scan(
            prompts.scan_user_text(info, kept, replied), lambda a: p._finalize_scan(a, kept))
        if result is None:
            # The model could not be reached: nothing was paid.
            p.log(f"[RA] scan of {chat_id} postponed: {answer['problem']}")
            return False
        found, problem = result
        matches = [m for m in found if not m.get("unsure") and not m.get("stopped")]
        await self._offer(matches, kept, chat_id, source, info)
        summary += f"; {len(kept)} read by the model" + scanning.summary_tail(found, matches, decisions.MIN_CONFIDENCE)
        if problem:
            summary += f" ({problem})"
        await p._record(source, chat_id, info, [x.id for x in kept], "decided",
                        {"action": "silent", "reason": summary + ".", **extra}, answer, cost)
        if problem and not await self._given_up(chat_id, info, len(kept), problem):
            return False
        self.unreadable.pop(chat_id, None)
        await p._advance(chat_id, newest_id)
        return True

    def _by_rules(self, candidates):
        """(the posts the model should read, what was dropped in words)."""
        s = self.p.settings
        dropped, kept = Counter(), []
        for post in candidates:
            reasons = [prefilter.COMMENT] if prefilter.is_comment(post.text) else prefilter.reasons_to_drop(
                post.text, max_cpm=s.get("maxCpm") or 85, min_years=s.get("minExperienceYears") or 2,
                max_age=s.get("maxDriverAge") or 60, max_percent=s.get("maxPercentPay") or 0)
            if reasons:
                dropped.update(reasons)
            else:
                kept.append(post)
        summary = f"{len(candidates)} new posts; {len(candidates) - len(kept)} dropped by the rules"
        if dropped:
            summary += " (" + ", ".join(f"{reason}: {n}" for reason, n in dropped.most_common()) + ")"
        return kept, summary

    async def _offer(self, matches, kept, chat_id, source, info):
        p = self.p
        by_id = {x.id: x for x in kept}
        for match in matches:
            post = by_id[match["message_id"]]
            match["author_id"] = str(post.sender_id) if post.sender_id else None
            match["post_key"] = scanning.post_key(post.text)
            hold = await courtesy.opening_hold(p.reader, post, p.clock()) if match.get("action") == "reply" else None
            if hold:
                match["held_by"] = list(match.get("held_by") or []) + [hold]
            match, checked = await p.finisher.check_opening(match, post, info)
            await p._record(source, chat_id, info, [post.id], "decided", match, cost=checked)

    async def _given_up(self, chat_id, info, count, problem):
        """Whether the model's answer was unreadable for the last time, and the owner was told."""
        self.unreadable[chat_id] += 1
        if self.unreadable[chat_id] < UNREADABLE_TRIES:
            return False
        return await self.p.tell_problem(
            chat_id, info.get("title"), f"{count} posts in {info.get('title') or chat_id} were not judged "
            f"({problem}, {UNREADABLE_TRIES} tries). Look there yourself if you need drivers today.")

    async def _replied(self, chat_id, kept):
        """The messages the posts reply to (scanning.py), by id; none when they cannot be read."""
        ids = scanning.replied_ids(kept)
        if not ids:
            return {}
        try:
            found = await self.p.reader.by_ids(chat_id, ids)
        except Exception as err:  # noqa: BLE001 - the posts are still judged, only without that context
            self.p.log(f"[RA] replied messages in {chat_id} not read: {type(err).__name__}")
            return {}
        return {m.id: m for m in found if m is not None}
