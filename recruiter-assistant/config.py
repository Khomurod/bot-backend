"""The worker's start-up values, from the environment the hub spawned it with.

The hub passes ONLY these names (services/recruiterAssistant/worker.js), never
its own environment: the worker cannot see BOT_TOKEN, DATABASE_URL or any
other deployment secret. A missing or malformed value is a configuration
error; main.py exits with code 78 so the hub does not restart it in a loop.
"""
import os
from dataclasses import dataclass


class ConfigError(Exception):
    pass


@dataclass(frozen=True)
class Config:
    api_id: int
    api_hash: str
    session: str
    anthropic_key: str
    hub_url: str
    token: str

    def __repr__(self):
        # Never print a credential, even by accident in a traceback.
        return f"Config(hub_url={self.hub_url!r}, api_id=<set>, api_hash=<set>, session=<set>, anthropic_key=<set>)"


def load(env=None):
    env = os.environ if env is None else env
    names = ("RA_TG_API_ID", "RA_TG_API_HASH", "RA_TG_SESSION", "RA_ANTHROPIC_KEY", "RA_HUB_URL", "RA_TOKEN")
    missing = [n for n in names if not str(env.get(n) or "").strip()]
    if missing:
        raise ConfigError(f"missing: {', '.join(missing)}")
    api_id = str(env["RA_TG_API_ID"]).strip()
    if not api_id.isdigit():
        raise ConfigError("RA_TG_API_ID is not a number")
    hub_url = str(env["RA_HUB_URL"]).strip().rstrip("/")
    if not hub_url.startswith("http://127.0.0.1:") and not hub_url.startswith("http://localhost:"):
        raise ConfigError("RA_HUB_URL must be the hub on this machine")
    return Config(
        api_id=int(api_id),
        api_hash=str(env["RA_TG_API_HASH"]).strip(),
        session=str(env["RA_TG_SESSION"]).strip(),
        anthropic_key=str(env["RA_ANTHROPIC_KEY"]).strip(),
        hub_url=hub_url,
        token=str(env["RA_TOKEN"]).strip(),
    )
