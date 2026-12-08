"""The owner's command "post this driver to HIRING": checked and built here. Pure.

docs/architecture/recruiter-assistant.md → Telegram commands. The model
(tasks.py) only proposes: which chat, which photos or files, the driver's
name, years and CPM, and which recruiter referred him. Everything that goes
out is built HERE from those fields, after checking each one in code:

- the source is a chat the assistant reads (the owner's two folders);
- every message is in that chat and is a photo, video or file (at most 10);
- the name is letters only, the years and the CPM are numbers inside the
  owner's limits (under the minimum experience or above the CPM ceiling is
  refused in words, never posted);
- the caption is the owner's fixed template; the only link in it is the
  "3rd party's referral" link to the recruiter's own Telegram profile, built
  from the resolved account, never from model text;
- the destination is the HIRING chat the owner set on the settings page, and
  the reply under it is the owner's own tag text from the settings.

Telegram cannot mix photos and files in one album, so they become two posts
(photos first, the caption on the first one).
"""
import html
import re

MAX_ITEMS = 10
NAME = re.compile(r"^[A-Za-z][A-Za-z' -]{0,39}$")
PICTURE_KINDS = ("photo", "video")


class Refused(ValueError):
    """The plan cannot be posted; the message says why, in words for the owner."""


def _kind(media_label):
    label = str(media_label or "")
    if label in PICTURE_KINDS:
        return "picture"
    if label.startswith("document"):
        return "file"
    return None


def _years(value, min_years):
    try:
        years = round(float(value), 1)
    except (TypeError, ValueError):
        raise Refused("the years of experience are not a number") from None
    if not 0 < years <= 60:
        raise Refused("the years of experience do not look right")
    if years < float(min_years or 0):
        raise Refused(f"the minimum we can hire is {float(min_years):g} yrs of exp (he has {years:g})")
    return years


def _cpm(value, max_cpm):
    try:
        cpm = int(value)
    except (TypeError, ValueError):
        raise Refused("the CPM is not a whole number") from None
    if cpm <= 0:
        raise Refused("the CPM is missing")
    if cpm > int(max_cpm or 85):
        raise Refused(f"{cpm} CPM is above the ceiling of {int(max_cpm or 85)}")
    return cpm


def _name(value, what):
    text = " ".join(str(value or "").split())
    if not NAME.match(text):
        raise Refused(f"the driver's {what} must be letters only")
    return text.upper()


def profile_link(person):
    """The recruiter's own Telegram profile: by @username when there is one."""
    username = str(person.get("username") or "")
    if re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{3,31}", username):
        return f"https://t.me/{username}"
    return f"tg://user?id={int(person['id'])}"


def caption_html(driver, cpm, years, link):
    """The owner's HIRING caption, as Telegram HTML."""
    return (
        f"Company driver - {cpm} CPM\n\n"
        f"{html.escape(driver)}\n"
        f"{years:g} yrs of exp\n\n"
        f'<a href="{html.escape(link, quote=True)}">3rd party\'s referral</a>'
    )


def caption_text(driver, cpm, years):
    """The same caption as plain text: what a reader sees, used to find it again after a timeout."""
    return f"Company driver - {cpm} CPM\n\n{driver}\n{years:g} yrs of exp\n\n3rd party's referral"


def build(plan, *, messages, person, source, destination, settings):
    """A proposed HIRING post → the post to show the owner, or Refused.

    plan: the model's fields. messages: the source chat's messages with the
    proposed ids (None where missing). person: the referring recruiter's
    account. source / destination: {id, title, username} of the chats.
    """
    ids = [int(i) for i in plan.get("message_ids") or []]
    if not ids:
        raise Refused("no photo or file was chosen")
    if len(ids) > MAX_ITEMS or len(set(ids)) != len(ids):
        raise Refused(f"at most {MAX_ITEMS} different photos or files")
    by_id = {m.id: m for m in messages if m is not None}
    groups = {"picture": [], "file": []}
    for message_id in ids:
        found = by_id.get(message_id)
        if found is None:
            raise Refused(f"message #{message_id} is not in {source.get('title') or 'that chat'}")
        kind = _kind(found.media)
        if kind is None:
            raise Refused(f"message #{message_id} is not a photo or file")
        groups[kind].append(message_id)
    driver = f"{_name(plan.get('last_name'), 'last name')} {_name(plan.get('first_name'), 'first name')}"
    years = _years(plan.get("years_of_experience"), settings.get("minExperienceYears"))
    cpm = _cpm(plan.get("cpm"), settings.get("maxCpm"))
    tag = " ".join(str(settings.get("hiringTagText") or "").split())
    return {
        "to": int(destination["id"]),
        "toTitle": destination.get("title") or "",
        "from_chat": int(source["id"]),
        "fromTitle": source.get("title") or "",
        "fromUsername": source.get("username") or "",
        "groups": [g for g in (groups["picture"], groups["file"]) if g],
        "caption": caption_html(driver, cpm, years, profile_link(person)),
        "captionText": caption_text(driver, cpm, years),
        "tag": tag,
        "recruiter": {"id": int(person["id"]), "name": person.get("name") or "", "username": person.get("username") or ""},
        "driver": driver,
    }
