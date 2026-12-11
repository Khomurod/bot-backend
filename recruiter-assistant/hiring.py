"""The owner's command "post this driver to HIRING": checked and built here. Pure.

docs/architecture/recruiter-assistant.md → Telegram commands. The model
(tasks.py) only proposes: which chat, which photos or files, the driver's
name, years and CPM, and which recruiter referred him. Everything that goes
out is built HERE from those fields, after checking each one in code:

- the source is a chat the assistant reads (the owner's two folders);
- every message is in that chat and is a picture: a photo, or an image sent
  as a file (posted as a photo). PDFs and other files (MVR, PSP) are left out:
  Safety pulls their own (the owner, 9 December 2026). At most 10, in the
  order given (CDL front, CDL back, then the other cards);
- the name is letters only; under the minimum experience is refused in words.
  Above the CPM ceiling or the percentage limit is a WARNING in the preview,
  never a refusal (11 December 2026: the owner accepted 90 CPM and the command
  wrote to the recruiter instead); his ✅ decides. Every line of the template
  is always there: years nobody knows say "? yrs", pay nobody gave is the
  standard 80 CPM, each said in the preview (9 December 2026: a post without
  them was "not our template");
- the driver's birth year, read from the CDL, is checked against the age
  limit and goes nowhere else (never into the post, the record or a log);
- the caption is the owner's fixed template; the only link in it is the
  "3rd party's referral" link to the recruiter's own Telegram profile, built
  from the resolved account, never from model text;
- the destination is the HIRING chat the owner set on the settings page, and
  the reply under it is the owner's own tag text from the settings, with his
  words for the card after it when he gave some ("…, he is ready asap").

All the pictures go as one album, the caption on the first one.
"""
import html
import re
from datetime import datetime, timezone

MAX_ITEMS = 10
MAX_COMMENT = 200
# The owner's standard offer when nobody gave the pay (11 December 2026); shown in the preview.
DEFAULT_CPM = 80
NAME = re.compile(r"^[A-Za-z][A-Za-z' -]{0,39}$")
PICTURE_KINDS = ("photo",)
# An image sent as a file is still a picture: the outbox posts it as a photo (sender.album).
IMAGE_FILE = re.compile(r"^document: .+[.](?:jpe?g|png|webp)$", re.IGNORECASE)
# A link whose preview shows a picture (a CDL in a channel post): the picture is posted (telegram_io).
LINK_PHOTO = "link photo"


class Refused(ValueError):
    """The plan cannot be posted; the message says why, in words for the owner."""


def _kind(media_label):
    label = str(media_label or "")
    if label in PICTURE_KINDS or label == LINK_PHOTO or IMAGE_FILE.match(label):
        return "picture"
    if label.startswith("document"):
        return "file"
    return None


def _years(value, min_years, warnings):
    """The years of CDL-A experience, or None when nobody knows them: the post then says "? yrs" and the
    preview tells the owner (11 December 2026: the command wrote to the recruiter instead of posting)."""
    try:
        years = round(float(value or 0), 1)
    except (TypeError, ValueError):
        raise Refused("the years of experience are not a number") from None
    if years == 0:
        warnings.append("the years of experience are not known: the post says ? yrs")
        return None
    if not 0 < years <= 60:
        raise Refused("the years of experience do not look right")
    if years < float(min_years or 0):
        raise Refused(f"the minimum we can hire is {float(min_years):g} yrs of exp (he has {years:g})")
    return years


def _cpm(value, max_cpm, warnings):
    """The CPM. Above the owner's ceiling is a warning in the preview, never a refusal: the owner may
    accept a driver's 90 (11 December 2026), and his ✅ on the preview decides."""
    try:
        cpm = int(value or 0)
    except (TypeError, ValueError):
        raise Refused("the CPM is not a whole number") from None
    if cpm == 0:
        warnings.append(f"the pay was not given: the standard {DEFAULT_CPM} CPM")
        cpm = DEFAULT_CPM
    if not 0 < cpm < 1000:
        raise Refused("the CPM does not look right")
    if cpm > int(max_cpm or 85):
        warnings.append(f"{cpm} CPM is above your ceiling of {int(max_cpm or 85)}")
    return cpm


def _pay(plan, settings, warnings):
    """The pay line: "80 CPM", or "30%" when the driver is paid a percentage of gross (9 December 2026:
    a post said "Payment 30%" and the template had no place for it). A limit is a warning, as for the CPM."""
    try:
        percent = int(plan.get("percent") or 0)
    except (TypeError, ValueError):
        raise Refused("the percentage is not a whole number") from None
    if percent:
        if not 0 < percent < 100:
            raise Refused("the percentage does not look right")
        limit = int(settings.get("maxPercentPay") or 0)
        if not limit:
            warnings.append("percentage pay is not allowed on the settings page")
        elif percent > limit:
            warnings.append(f"{percent}% is above your limit of {limit}% of gross")
        return f"{percent}%"
    return f"{_cpm(plan.get('cpm'), settings.get('maxCpm'), warnings)} CPM"


def _tag(settings, comment):
    """The reply under the card: the owner's tag, and his words for it (11 December 2026: "tell them he is
    ready asap, in IL now as a comment in the card" → "please check his mvr and psp @…, he is ready asap…")."""
    tag = " ".join(str(settings.get("hiringTagText") or "").split())
    words = " ".join(str(comment or "").split()).strip(" ,.")[:MAX_COMMENT]
    if re.search(r"https?://|www\.|t\.me/", words, re.IGNORECASE):
        raise Refused("the comment under the card may not contain a link")
    return f"{tag}, {words}" if tag and words else (tag or words)


def _age_ok(birth_year, max_age, year):
    """Refused only when the CDL's birth year makes the driver surely older than the limit (0 = not read)."""
    try:
        born = int(birth_year or 0)
    except (TypeError, ValueError):
        return
    if born and max_age and year - born - 1 > int(max_age):
        raise Refused(f"the driver is over our age limit of {int(max_age)}")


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


def _years_text(years):
    return "?" if years is None else f"{years:g}"


def caption_html(driver, pay, years, link):
    """The owner's HIRING caption, as Telegram HTML: the fixed template, every line always there."""
    return (
        f"Company driver - {pay}\n\n"
        f"{html.escape(driver)}\n"
        f"{_years_text(years)} yrs of exp\n\n"
        f'<a href="{html.escape(link, quote=True)}">3rd party\'s referral</a>'
    )


def caption_text(driver, pay, years):
    """The same caption as plain text: what a reader sees, used to find it again after a timeout."""
    return f"Company driver - {pay}\n\n{driver}\n{_years_text(years)} yrs of exp\n\n3rd party's referral"


def build(plan, *, messages, person, source, destination, settings, year=None):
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
    if not groups["picture"]:
        raise Refused("no photo of the documents was chosen (PDFs are left out: Safety pulls their own)")
    driver = f"{_name(plan.get('last_name'), 'last name')} {_name(plan.get('first_name'), 'first name')}"
    warnings = []
    years = _years(plan.get("years_of_experience"), settings.get("minExperienceYears"), warnings)
    pay = _pay(plan, settings, warnings)
    _age_ok(plan.get("birth_year"), settings.get("maxDriverAge"), year or datetime.now(timezone.utc).year)
    tag = _tag(settings, plan.get("comment"))
    return {
        "to": int(destination["id"]),
        "toTitle": destination.get("title") or "",
        "from_chat": int(source["id"]),
        "fromTitle": source.get("title") or "",
        "fromUsername": source.get("username") or "",
        "groups": [groups["picture"]],
        "caption": caption_html(driver, pay, years, profile_link(person)),
        "captionText": caption_text(driver, pay, years),
        "tag": tag,
        "recruiter": {"id": int(person["id"]), "name": person.get("name") or "", "username": person.get("username") or ""},
        "driver": driver,
        "warnings": warnings,
    }


UPLOAD_KINDS = {"cdl_front": "CDL front", "cdl_back": "CDL back", "med_card": "med card"}


def years_since(issued, today):
    """Full years from a CDL-A original issue date ("YYYY-MM-DD") to today; 0 when it cannot be read."""
    try:
        y, m, d = (int(x) for x in str(issued or "").split("-"))
        return today.year - y - ((today.month, today.day) < (m, d))
    except (TypeError, ValueError):
        return 0


def build_upload(reading, *, upload_id, order, person, source, destination, settings, today=None):
    """Photos the owner gave the assistant himself (11 December 2026) → the post to show him, or Refused.

    reading: what the model read from the photos and the owner's words (photo_post.py). order: the
    photos to post, as (index, kind), CDL front first. The same template and checks as build(): pay
    the owner did not give is the standard 80 CPM; the years come from the CDL-A original issue date;
    automatic-only is fine; the birth year only checks the age limit.
    """
    today = today or datetime.now(timezone.utc).date()
    cdl_class = str(reading.get("cdl_class") or "").strip().upper()
    if cdl_class and not cdl_class.startswith("A"):
        raise Refused(f"the CDL is class {cdl_class[:3]}: we hire CDL-A only")
    if not order or order[0][1] != "cdl_front":
        raise Refused("I could not see the front of the CDL in the photos")
    driver = f"{_name(reading.get('last_name'), 'last name')} {_name(reading.get('first_name'), 'first name')}"
    warnings = []
    years = _years(years_since(reading.get("cdl_a_original_issue"), today), settings.get("minExperienceYears"), warnings)
    pay = _pay({"cpm": reading.get("cpm") or 0, "percent": 0}, settings, warnings)
    _age_ok(reading.get("birth_year"), settings.get("maxDriverAge"), today.year)
    return {
        "to": int(destination["id"]),
        "toTitle": destination.get("title") or "",
        "from_chat": int(source["id"]),
        "fromTitle": source.get("title") or "",
        "fromUsername": source.get("username") or "",
        "groups": [],
        "upload": {"id": upload_id, "order": [n for n, _ in order], "kinds": [UPLOAD_KINDS[k] for _, k in order]},
        "caption": caption_html(driver, pay, years, profile_link(person)),
        "captionText": caption_text(driver, pay, years),
        "tag": _tag(settings, reading.get("comment")),
        "recruiter": {"id": int(person["id"]), "name": person.get("name") or "", "username": person.get("username") or ""},
        "driver": driver,
        "warnings": warnings,
    }
