"""The owner's working hours: is the assistant allowed to decide right now?

Pure. One window per day in the settings' time zone, {"from": "06:00",
"to": "21:00"} or None for a closed day. Outside the window nothing is decided
and no cursor moves; when it opens the worker catches up
(docs/architecture/recruiter-assistant.md → Where it reads, and when).
"""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


def _minutes(hhmm):
    hours, minutes = str(hhmm).split(":")
    return int(hours) * 60 + int(minutes)


def local_now(now_utc, tz_name):
    """`now_utc` (aware) in the settings' zone. Raises ZoneInfoNotFoundError for an unknown zone."""
    try:
        zone = ZoneInfo(str(tz_name))
    except ValueError as err:
        raise ZoneInfoNotFoundError(str(tz_name)) from err
    return now_utc.astimezone(zone)


def is_open(now_utc, schedule, tz_name):
    """True while `now_utc` falls inside today's window.

    A malformed day, or a zone this machine cannot read, is CLOSED: hours
    shifted by a wrong zone would be worse than no hours at all, and a worker
    that never opens is noticed at once.
    """
    if not isinstance(schedule, dict):
        return False
    try:
        local = local_now(now_utc, tz_name)
    except ZoneInfoNotFoundError:
        return False
    window = schedule.get(DAYS[local.weekday()])
    if not isinstance(window, dict):
        return False
    try:
        start = _minutes(window["from"])
        end = _minutes(window["to"])
    except (KeyError, ValueError, TypeError):
        return False
    minute = local.hour * 60 + local.minute
    return start <= minute < end


def local_date(now_utc, tz_name):
    """Today's date in the settings' zone, as YYYY-MM-DD (UTC if the zone cannot be read)."""
    try:
        return local_now(now_utc, tz_name).strftime("%Y-%m-%d")
    except ZoneInfoNotFoundError:
        return now_utc.astimezone(timezone.utc).strftime("%Y-%m-%d")


def utcnow():
    return datetime.now(timezone.utc)
