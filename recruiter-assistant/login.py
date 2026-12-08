"""Make the Telegram login for the Recruiter Assistant. Run it ONCE, yourself.

    pip install -r recruiter-assistant/requirements.txt
    python recruiter-assistant/login.py

It asks for the API ID and API hash (my.telegram.org → API development tools),
the phone number, the code Telegram sends to your app and, if you use one, your
two-step verification password. You type them here; they are not stored. The
result is a new device in your Telegram ("Wenze Recruiter Assistant"), saved as
a long line of text in a file in your home folder.

Then: open Settings → Recruiter Assistant, paste the API ID, the API hash and
that text into the Telegram login fields, save, and DELETE the file. Do not use
the same login anywhere else: Telegram may end a login that runs in two places.
"""
import asyncio
import getpass
import os
import pathlib

from telethon import TelegramClient
from telethon.sessions import StringSession

from telegram_io import DEVICE


async def make_login():
    api_id = input("Telegram API ID (digits): ").strip()
    api_hash = getpass.getpass("Telegram API hash (hidden): ").strip()
    phone = input("The account's phone number, with country code (example +1...): ").strip()
    client = TelegramClient(StringSession(), int(api_id), api_hash, **DEVICE)
    await client.start(
        phone=phone,
        code_callback=lambda: input("The login code Telegram just sent you: ").strip(),
        password=lambda: getpass.getpass("Two-step verification password (hidden, Enter if none): "),
    )
    session = client.session.save()
    me = await client.get_me()
    # Disconnect only. A log-out here would end the login we just made.
    await client.disconnect()

    out = pathlib.Path.home() / "recruiter-assistant-session.txt"
    out.write_text(session, encoding="utf-8")
    try:
        os.chmod(out, 0o600)
    except OSError:
        pass
    print()
    print(f"Done: logged in as {me.first_name or 'your account'}.")
    print(f"The login is in {out}")
    print("Paste its contents into Settings -> Recruiter Assistant -> Telegram session, save, then delete the file.")


if __name__ == "__main__":
    asyncio.run(make_login())
