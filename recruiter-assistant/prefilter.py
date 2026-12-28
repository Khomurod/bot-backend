"""Drop driver offers that clearly break a hard rule, before any model is paid.

Pure. Applied to posts in the scanned groups only (a private conversation
goes to the model whole). CONSERVATIVE BY DESIGN: a post is dropped only when
its words say so plainly ("lease-to-own", "35%", "SAP step 3", "1 year exp", "driver kerak");
anything unclear is kept and left to the model, because a good driver
silently dropped costs more than one extra model call.

Limits come from the settings (max CPM, max percentage of gross, minimum
experience, age limit);
nothing about a specific recruiter or group is written here.
"""
import re
from datetime import timedelta

_FLAGS = re.IGNORECASE

# The owner (9 and 11 December 2026): company drivers and owner-operators are hired; lease only for TEAM
# drivers, and never lease-to-own.
LEASE_TO_OWN = re.compile(r"\blease[\s-]*(?:to|2)[\s-]*own\b|\blease[\s-]*purchase\b|\brent[\s-]*to[\s-]*own\b", _FLAGS)
LEASE = re.compile(r"\blease\b", _FLAGS)
SOLO = re.compile(r"\bsolo\b", _FLAGS)
TEAM = re.compile(r"\bteams?\b", _FLAGS)
SOLO_LEASE = "lease for a solo driver (lease is for team drivers only)"
# An owner-operator or lease offer: its percentage is the share of gross it keeps, not a company driver's pay.
OWNER_OP = re.compile(r"\bowner[\s-]*op(?:erator)?s?\b|\bo\s*/\s*o\b|\blease\b", _FLAGS)
PERCENT_PAY = re.compile(r"\b(1[5-9]|[2-6]\d)\s?%", _FLAGS)
# 9 December 2026: "Sap completed clean driver kere 2year exp" ("kere" = needed) was answered as an
# offer. A recruiter asking for a driver is a request, never an offer. "ish kerak" (needs a job) is not one.
DEMAND = re.compile(
    r"\b(?:drivers?|haydovchi\w*|shofyor\w*)\b(?:\W+\w+){0,4}?\W+(?<!ish )(?<!ishga )(?<!job )(?<!work )ker(?:e|ak)\b"
    r"|\bkimda\s+bor\b|\blooking\s+for\s+(?:an?\s+)?(?:\w+\s+){0,2}drivers?\b"
    r"|\bneed(?:ed|s)?\s+(?:an?\s+)?(?:\w+\s+){0,2}drivers?\b|\bdrivers?\s+(?:is\s+|are\s+)?needed\b"
    r"|\b(?:we\s+are|we're|now)\s+hiring\b|\bhiring\s+(?:\w+\s+){0,2}drivers?\b",
    _FLAGS,
)
DEMAND_REASON = "asks for a driver (not an offer)"
FIXED_PAY = re.compile(
    r"\$\s?\d[\d,]*(?:\.\d+)?\s*(?:/|per\s+|a\s+)\s*(?:week|wk|day|month)\b"
    r"|\b(?:fixed|flat|guaranteed)\s+(?:pay|salary|weekly|rate)\b|\bweekly\s+salary\b",
    _FLAGS,
)
SAP_MENTION = re.compile(r"\bsap\b", _FLAGS)
SAP_CLEAN = re.compile(
    r"\bno\s+sap\b|\bsap\s*[:\-]?\s*(?:no|none|clean|n/?a)\b|\bsap\b[^.\n]{0,25}\b(?:complet|done|finish|passed|cleared)",
    _FLAGS,
)
# 9 December 2026: a post with a Clearinghouse "PROHIBITED STATUS" was asked about as "not in the rules":
# a prohibited driver may not drive until the SAP program is done, so it is an open SAP.
CLEARINGHOUSE_PROHIBITED = re.compile(
    r"\bprohibited\s+status\b|\b(?:clearing\s*house|clh)\b[^\n]{0,40}\bprohibited\b|\bprohibited\b[^\n]{0,20}\b(?:clearing\s*house|clh)\b",
    _FLAGS,
)
AMAZON = re.compile(r"\bamazon\b|\brelay\s+loads?\b", _FLAGS)
NO_AMAZON = re.compile(r"\bno\s+amazon\b|\bnot\s+amazon\b", _FLAGS)
ONLY_OTHER_TRAILER = re.compile(
    r"\b(?:reefer|flatbed|tanker|car\s*hauler|hopper|step\s*deck)\s+only\b"
    r"|\bonly\s+(?:reefer|flatbed|tanker|car\s*hauler|hopper|step\s*deck)\b",
    _FLAGS,
)
LOCAL_ONLY = re.compile(r"\bhome\s+daily\b|\blocal\s+only\b|\bonly\s+local\b", _FLAGS)
W2 = re.compile(r"\bw[\s-]?2\b", _FLAGS)
PASSENGER = re.compile(r"\b(?:passengers?|riders?|co-?rider)\b", _FLAGS)
NO_PASSENGER = re.compile(r"\bno\s+(?:passengers?|riders?)\b|\bwithout\s+(?:a\s+)?(?:passengers?|riders?)\b", _FLAGS)
# The owner, 9 December 2026 (after Safety): a passenger who is the driver's wife or husband is allowed.
SPOUSE = re.compile(r"\b(?:wife|husband|spouse|xotin\w*)\b", _FLAGS)
PET = re.compile(r"\b(?:pets?|dogs?|cats?|puppy)\b", _FLAGS)
NO_PET = re.compile(r"\bno\s+(?:pets?|dogs?|cats?)\b|\bwithout\s+(?:a\s+)?(?:pets?|dogs?|cats?)\b", _FLAGS)

# "85 cpm", "0.90/mile", "90 cents per mile", "cpm: 88"
CPM_CENTS = re.compile(r"\b(\d{2,3}(?:\.\d+)?)\s*(?:c\b|cents?\b)?\s*(?:cpm|c/m|per\s+mile|/\s*mile|a\s+mile)\b", _FLAGS)
CPM_LABEL = re.compile(r"\bcpm\s*[:\-=]?\s*\$?\s*(\d(?:\.\d+)?|\d{2,3})\b", _FLAGS)
CPM_DOLLARS = re.compile(r"\$?\s*\b(0?\.\d{2})\s*(?:cpm|/\s*mile|per\s+mile|a\s+mile)\b", _FLAGS)

# "2 years exp", "experience: 1.5 yrs", "6 months of experience", "exp 1y"
EXP_NEAR = re.compile(
    r"(?:\bexp(?:erience)?\b[^\n\d]{0,20}(\d{1,2}(?:\.\d)?)\s*\+?\s*(years?|yrs?|y\b|months?|mos?\b))"
    r"|(?:(\d{1,2}(?:\.\d)?)\s*\+?\s*(years?|yrs?|y\b|months?|mos?\b)[^\n\d]{0,20}\bexp(?:erience)?\b)",
    _FLAGS,
)
AGE = re.compile(r"\bage\s*[:\-]?\s*(\d{2})\b|\b(\d{2})\s*(?:y/?o|years?\s+old)\b", _FLAGS)
# How long the driver has held the CDL: "CDL 5 months", "CDL-A: 1 year", "18 months with CDL".
# 8 December 2026: "3 years exp actual / with CDL 5 months" was opened; the minimum is the CDL's own age.
CDL_HELD = re.compile(
    r"\bcdl\b[^\n\d]{0,15}(\d{1,2}(?:\.\d)?)\s*\+?\s*(years?|yrs?|y\b|months?|mos?\b)"
    r"|(\d{1,2}(?:\.\d)?)\s*\+?\s*(years?|yrs?|y\b|months?|mos?\b)\s+(?:of\s+|with\s+|on\s+)?(?:a\s+)?cdl\b",
    _FLAGS,
)

# 8 December 2026: a one-word reply ("dm") under another recruiter's post was opened as if it
# were the offer, and its commenter written to. A post this short is a comment, never an offer.
WORD = re.compile(r"\w+")
MIN_POST_WORDS = 5
COMMENT = "a comment, not a driver post"
# The youngest anyone holds a CDL: experience plus this is the least the driver's age can be
# (8 December 2026: "43 years" of experience was offered under an age limit of 60).
CDL_MIN_AGE = 18
# What a driver's papers arrive as (chat_message.py's media labels).
PAPERS = ("photo", "link photo", "document")
OFFERED_WITHIN = timedelta(hours=24)


def _cpm_values(text):
    values = []
    for m in CPM_CENTS.finditer(text):
        values.append(float(m.group(1)))
    for m in CPM_LABEL.finditer(text):
        raw = float(m.group(1))
        values.append(raw * 100 if raw < 5 else raw)
    for m in CPM_DOLLARS.finditer(text):
        values.append(float(m.group(1)) * 100)
    # 20-200 cents a mile is a pay rate; anything else is another number near "mile".
    return [v for v in values if 20 <= v <= 200]


def _years(pattern, text):
    """Each duration the pattern finds, in years ("5 months" = 0.42)."""
    found = []
    for m in pattern.finditer(text):
        number = m.group(1) or m.group(3)
        unit = (m.group(2) or m.group(4) or "").lower()
        if number is None:
            continue
        value = float(number)
        found.append(value / 12 if unit.startswith("m") else value)
    return found


def _experience_years(text):
    return _years(EXP_NEAR, text)


def _ages(text):
    ages = []
    for m in AGE.finditer(text):
        ages.append(int(m.group(1) or m.group(2)))
    return [a for a in ages if 18 <= a <= 99]


def is_comment(text):
    """Too short to offer a driver ("dm", "+", "pm me"): never sent to the model as a post."""
    return len(WORD.findall(str(text or ""))) < MIN_POST_WORDS


def offers_driver(message):
    """A group message that offers a driver: papers or photos, or a post naming years of experience.

    Telegram keeps usernames ending in "bot" for bots (the website's applications come from one)."""
    if message.from_owner or message.sender_username.lower().endswith("bot"):
        return False
    text = message.text or ""
    return message.media.startswith(PAPERS) or bool(
        not is_comment(text) and _experience_years(text) and not DEMAND.search(text))


def for_owner(history, new):
    """The new messages of a partner group the owner would answer: they name him or reply to him, offer a
    driver, or come from someone who offered one there within a day ("he wants 90", "can we do it?")."""
    owner_ids = {m.id for m in history if m.from_owner}
    offers = [m for m in history if offers_driver(m)]
    return [m for m in new if not m.from_owner and (
        m.mentions_owner or m.reply_to in owner_ids
        or any(o.sender_id == m.sender_id and m.date - o.date <= OFFERED_WITHIN for o in offers))]


def reasons_to_drop(text, max_cpm=85, min_years=2.0, max_age=60, max_percent=30):
    """Plain-words reasons this post breaks a hard rule; an empty list keeps it."""
    text = str(text or "")
    reasons = []
    if DEMAND.search(text):
        reasons.append(DEMAND_REASON)
    if LEASE_TO_OWN.search(text):
        reasons.append("lease-to-own")
    elif LEASE.search(text) and SOLO.search(text) and not TEAM.search(text):
        reasons.append(SOLO_LEASE)
    percents = [int(m.group(1)) for m in PERCENT_PAY.finditer(text)]
    if percents and min(percents) > int(max_percent) and not OWNER_OP.search(text):
        reasons.append(f"asks more than {int(max_percent)}% of gross" if max_percent else "asks a percentage of gross")
    if FIXED_PAY.search(text):
        reasons.append("asks fixed pay")
    if (SAP_MENTION.search(text) and not SAP_CLEAN.search(text)) or CLEARINGHOUSE_PROHIBITED.search(text):
        reasons.append("SAP not completed")
    if AMAZON.search(text) and not NO_AMAZON.search(text):
        reasons.append("Amazon loads")
    if ONLY_OTHER_TRAILER.search(text):
        reasons.append("wants another trailer type only")
    if LOCAL_ONLY.search(text):
        reasons.append("local or home daily")
    if W2.search(text):
        reasons.append("W2")
    if PASSENGER.search(text) and not NO_PASSENGER.search(text) and not SPOUSE.search(text):
        reasons.append("wants a passenger")
    if PET.search(text) and not NO_PET.search(text):
        reasons.append("wants a pet on the truck")
    cpms = _cpm_values(text)
    if cpms and min(cpms) > float(max_cpm):
        reasons.append(f"asks more than {int(max_cpm)} CPM")
    years = _experience_years(text)
    if years and max(years) < float(min_years):
        reasons.append(f"less than {min_years:g} years of experience")
    elif any(held < float(min_years) for held in _years(CDL_HELD, text)):
        # The owner's hard rule is years of CDL: "actual" experience without the CDL does not count.
        reasons.append(f"CDL held less than {min_years:g} years")
    ages = _ages(text)
    if ages and min(ages) > int(max_age):
        reasons.append(f"older than {int(max_age)}")
    elif years and not ages and max(years) + CDL_MIN_AGE > int(max_age):
        reasons.append(f"older than {int(max_age)} ({max(years):g} years of experience)")
    return reasons
