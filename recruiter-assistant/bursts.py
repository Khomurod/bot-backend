"""Wait until a chat goes quiet before handling it.

People type in bursts ("Hello" / forward / "still available?"). Handling the
first line alone would answer half a thought, so each new message restarts a
short timer for its chat, and the chat is handled once, when the timer runs
out. A failure in the handler is logged and never stops the worker.
"""
import asyncio


class Debouncer:
    def __init__(self, settle_seconds, handler, log=print):
        self.settle_seconds = settle_seconds
        self.handler = handler
        self.log = log
        self._timers = {}

    def poke(self, key):
        timer = self._timers.get(key)
        if timer and not timer.done():
            timer.cancel()
        self._timers[key] = asyncio.ensure_future(self._fire_later(key))

    async def _fire_later(self, key):
        try:
            await asyncio.sleep(self.settle_seconds)
        except asyncio.CancelledError:
            return
        self._timers.pop(key, None)
        try:
            await self.handler(key)
        except Exception as err:  # noqa: BLE001 - one chat's failure must not stop the others
            self.log(f"[RA] handling chat {key} failed: {type(err).__name__}: {err}")

    def pending(self):
        return sum(1 for t in self._timers.values() if not t.done())
