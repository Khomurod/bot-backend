# recruiter-assistant/

The Recruiter Assistant's worker: the owner's own Telegram account, talking to
third-party recruiters. Python, a child process of `index.js`, started only
while Settings → Recruiter Assistant is not Off.

**Read [`docs/architecture/recruiter-assistant.md`](../docs/architecture/recruiter-assistant.md)
before changing anything here.** Only `sender.py` writes to Telegram, and
only what "Ask me first" needs (send a message, forward a post, mark a chat
unread), called only by `outbox.py` for drafts the owner approved with ✅;
`test_read_only.py` fails the moment anything else writes.

| File | What it does |
|---|---|
| `main.py` | Entry point: start-up, the minute tick, the five-minute heartbeat |
| `config.py` | The `RA_*` values the hub passes; exit 78 when one is missing |
| `telegram_io.py` | Telethon, reading only |
| `outbox.py`, `sender.py` | Send what the owner approved (a reply after a last look at the chat; actions elsewhere to allowed chats only); the only writer |
| `commands.py` | The owner's plain-words chat: answers and change proposals |
| `brain.py` | The only file that imports the Anthropic SDK; one question, structured answer |
| `pipeline.py` | Read → pre-filter → ask → guard → record; schedule, budget, catch-up |
| `prefilter.py`, `guards.py`, `decisions.py`, `prompts.py`, `schedule.py`, `pricing.py` | The pure rules |
| `hub.py` | The hub's internal routes (no database access here) |
| `login.py` | Run ONCE, by the owner, on their own computer: makes the Telegram login |

## Making the Telegram login (once)

```
pip install -r recruiter-assistant/requirements.txt
python recruiter-assistant/login.py
```

It asks for the API ID and hash (my.telegram.org), the phone number, the code
Telegram sends and the two-step password if there is one; those are typed into
the terminal and not stored. The login is written to a file in the home
folder: paste it into Settings → Recruiter Assistant, save, delete the file,
and never use that login anywhere else.

## Tests

```
python -m unittest discover -s recruiter-assistant -p "test_*.py"
```

No Telethon, no Anthropic SDK and no network are needed: the pipeline is
tested with fakes. (On Windows, `pip install tzdata` once if the schedule tests
cannot find America/Chicago.)
