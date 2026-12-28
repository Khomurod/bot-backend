"""Recruiter Assistant worker — started and supervised by the hub (index.js).

Logs in as the owner's Telegram account, reads the watched chats, decides
with Claude what the owner would answer, and records it through the hub, which
tells the owner. In mode "ask" it then sends what the owner approved with ✅
(outbox.py, sender.py); in mode "auto" also what the hub approved because the
model was sure enough; in mode "shadow" it sends nothing.
docs/architecture/recruiter-assistant.md.

Exit codes: 78 = a configuration problem no restart can fix (the hub does not
restart it); anything else = restart with backoff.
"""
import asyncio
import sys

import config as cfg
import schedule
from bursts import Debouncer
from hub import Hub, HubError
from pipeline import Pipeline

EXIT_CONFIG = 78
SETTLE_SECONDS = 6
TICK_SECONDS = 60
FOLDER_REFRESH_SECONDS = 600
HEARTBEAT_SECONDS = 300
OUTBOX_SECONDS = 10
LEARN_SECONDS = 24 * 3600
# 11 December 2026: the owner's answers learned minutes after them; Safety's answers in HIRING read
# when one arrives (and every few minutes, for one missed); the weekly digest checked a few times a day.
LEARN_NOW_SECONDS = 600
RELAY_SETTLE_SECONDS = 20
RELAY_SECONDS = 300
DIGEST_SECONDS = 3 * 3600
# Migration 0128: a paid replay a super admin queued is picked up within a minute.
REPLAY_SECONDS = 60


def log(message):
    print(message, flush=True)


async def every(seconds, fn, name):
    while True:
        try:
            await fn()
        except Exception as err:  # noqa: BLE001 - a failed pass is retried on the next one
            log(f"[RA] {name} failed: {type(err).__name__}: {err}")
        await asyncio.sleep(seconds)


async def report_fatal(hub, kind, reason):
    """Tell the owner once a day, through the hub, why the worker stopped."""
    day = schedule.local_date(schedule.utcnow(), "America/Chicago")
    try:
        await hub.record({
            "eventKey": f"{kind}:{day}", "source": "system", "outcome": "error",
            "reason": reason, "messageIds": [],
        })
    except HubError as err:
        log(f"[RA] could not report the problem to the hub: {err}")


async def run(conf):
    # Imported here so a missing package is a clear start-up error, not an import-time crash.
    from brain import Brain
    from commands import Commander
    from learner import Learner
    from lookup import Lookup
    from owner_acts import OwnerActs
    from photo_post import PhotoPost
    from outbox import Outbox
    from sender import Sender
    from live_replay import ReplayRunner
    from safety_relay import SafetyRelay
    from tasks import TaskPlanner
    from weekly import Digest
    from telegram_io import LoginInvalid, TelegramReader

    hub = Hub(conf.hub_url, conf.token)
    reader = TelegramReader(conf.api_id, conf.api_hash, conf.session)
    try:
        await reader.start()
    except LoginInvalid:
        await report_fatal(hub, "login", "The Telegram login of the Recruiter Assistant no longer works. "
                           "Make a new one with the login helper and save it on the settings page.")
        return EXIT_CONFIG

    brain = Brain(conf.anthropic_key)
    learner = Learner(reader, hub, clock=schedule.utcnow, log=log)
    pipeline = Pipeline(reader, brain, hub, log=log, learner=learner)
    await pipeline.load()
    await pipeline.refresh_folder()
    debouncer = Debouncer(SETTLE_SECONDS, pipeline.on_chat_quiet, log=log)
    relay = SafetyRelay(pipeline)
    relay_debouncer = Debouncer(RELAY_SETTLE_SECONDS, lambda _chat_id: relay.run_once(), log=log)
    digest = Digest(brain, hub, charge=pipeline.charge, budget_ok=pipeline.budget_ok, log=log)
    replay = ReplayRunner(pipeline)
    outbox = Outbox(reader, Sender(reader.client), hub, log=log, allowed_ids=pipeline.allowed_ids,
                    on_opened=pipeline.note_opened, notes=pipeline.notes, watched_ids=pipeline.watched_ids,
                    may_forward=pipeline.may_forward)
    tasks = TaskPlanner(reader, brain, hub, lambda: pipeline.settings, pipeline.read_ids,
                        charge=pipeline.charge, budget_ok=pipeline.budget_ok, log=log)
    lookup = Lookup(reader, brain, hub, lambda: pipeline.settings, pipeline.read_ids, pipeline.hiring_ids,
                    charge=pipeline.charge, budget_ok=pipeline.budget_ok, log=log)
    acts = OwnerActs(reader, hub, lambda: pipeline.settings, lambda: pipeline.finisher.presend, pipeline._limits, log=log)
    photos = PhotoPost(reader, brain, hub, lambda: pipeline.settings, pipeline.read_ids, charge=pipeline.charge,
                       budget_ok=pipeline.budget_ok, log=log)
    commander = Commander(brain, hub, lambda: pipeline.settings, log=log, tasks=tasks, lookup=lookup, acts=acts,
                          photos=photos)

    async def listen_to_owner():
        # A long poll: the hub answers at once when the owner writes, or after 25 seconds of quiet.
        while True:
            try:
                await commander.run_once(wait=25)
            except Exception as err:  # noqa: BLE001 - a failed round is retried after a short pause
                log(f"[RA] owner chat failed: {type(err).__name__}: {err}")
                await asyncio.sleep(5)

    async def send_approved():
        # Only in "ask" and "auto": the hub hands out nothing otherwise, but there is no reason to ask it.
        if pipeline.settings.get("mode") in ("ask", "auto") and not pipeline.settings.get("paused"):
            await outbox.run_once()

    async def on_incoming(chat_id):
        if pipeline.note_hiring(chat_id):
            relay_debouncer.poke(chat_id)
        elif chat_id in pipeline.watched_ids():
            debouncer.poke(chat_id)

    reader.on_incoming(on_incoming)

    async def on_outgoing(chat_id, message_id):
        pipeline.note_hiring(chat_id)
        if chat_id in pipeline.watched_ids() and not outbox.note.mine(chat_id, message_id):
            await pipeline.owner_wrote(chat_id, message_id)
            learner.owner_wrote(chat_id)

    reader.on_outgoing(on_outgoing)
    stopped = {"code": 1}

    async def tick():
        await pipeline.tick()
        if brain.fatal:
            await report_fatal(hub, "model", brain.fatal)
            stopped["code"] = EXIT_CONFIG
            await reader.stop()

    async def learn():
        # The owner's own answers to recruiters, read from the watched chats: 90 days the first time,
        # then once a day. Before the first pass ends, the stored ones are searched already.
        await learner.mine(pipeline.watched_ids())

    async def heartbeat():
        await hub.heartbeat({**pipeline.status(), "pendingChats": debouncer.pending(),
                             "connected": reader.client.is_connected()})

    tasks = [
        asyncio.ensure_future(every(TICK_SECONDS, tick, "tick")),
        asyncio.ensure_future(every(FOLDER_REFRESH_SECONDS, pipeline.refresh_folder, "folder refresh")),
        asyncio.ensure_future(every(HEARTBEAT_SECONDS, heartbeat, "heartbeat")),
        asyncio.ensure_future(every(OUTBOX_SECONDS, send_approved, "outbox")),
        asyncio.ensure_future(every(LEARN_SECONDS, learn, "learning")),
        asyncio.ensure_future(every(LEARN_NOW_SECONDS, learner.mine_recent, "learning at once")),
        asyncio.ensure_future(every(RELAY_SECONDS, relay.run_once, "Safety relay")),
        asyncio.ensure_future(every(DIGEST_SECONDS, digest.run_once, "weekly digest")),
        asyncio.ensure_future(every(REPLAY_SECONDS, replay.run_once, "replay")),
        asyncio.ensure_future(listen_to_owner()),
    ]
    log(f"[RA] started in mode {pipeline.settings.get('mode')}: {len(pipeline.watched_ids())} chats watched, "
        f"{len(pipeline.scan_ids())} groups scanned")
    try:
        await reader.run_until_disconnected()
    finally:
        for task in tasks:
            task.cancel()
    return stopped["code"]


async def probe(conf):
    """`--probe`: log in once, tell the hub who is logged in and which folders exist, and stop.

    The settings page runs it when the login is saved and on "Refresh", so the
    folders can be chosen by name before the assistant is switched on.
    """
    from telegram_io import LoginInvalid, TelegramReader

    hub = Hub(conf.hub_url, conf.token)
    reader = TelegramReader(conf.api_id, conf.api_hash, conf.session)
    try:
        await reader.start()
    except LoginInvalid:
        await report_fatal(hub, "login", "The Telegram login of the Recruiter Assistant does not work. "
                           "Make a new one with the login helper and save it on the settings page.")
        return EXIT_CONFIG
    try:
        await Pipeline(reader, None, hub, log=log).report_telegram(await reader.folders())
        log("[RA] probe: folders reported")
    finally:
        await reader.stop()
    return 0


def main():
    try:
        conf = cfg.load()
    except cfg.ConfigError as err:
        log(f"[RA] configuration problem: {err}")
        return EXIT_CONFIG
    try:
        if "--probe" in sys.argv[1:]:
            return asyncio.run(probe(conf))
        return asyncio.run(run(conf))
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
