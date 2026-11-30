# Employee birthday cards and Company Employees

> Read this before changing `services/employeeBirthdayWishService.js`,
> `services/employees/`, `database/companyEmployees.js`, `assets/birthday/`,
> the employee columns of `employee_birthdays` (migration 0084), or the admin's
> Birthdays → Employees tab (Users → Company Employees until October 2026).

## What the owner asked for (23 October 2026)

On an employee's birthday the bot posts **one post per employee** to the
employee group (`EMPLOYEE_GROUP_ID`):

- **a card in the company's own template** — the logo, "Happy Birthday", the
  employee's photo in the frame, their **full first name** from the staff list
  ("Testbek", never a short form) in white, their **American name** ("Sam
  Example") in grey under it, and "WENZE TEAM";
- **the owner's fixed caption, word for word**, tagging the employee:

  ```
  Dear @username,

  Wishing you all the best that life has to offer.
  Together, we grow stronger and achieve more!
  ```

**No model writes or varies the caption.** The AI birthday message
(`services/employeeBirthdayMessage.js`, capability `employee_birthday_message`)
and its "AI instructions" / "fallback template" settings were removed. The two
columns stay in `employee_birthday_settings` with their defaults and are not
read; dropping a column is not additive.

## The card

`services/employees/birthdayCard.js` draws it with `sharp`:

- `assets/birthday/card-background.jpg` is the owner's template with the photo
  frame and the two name lines cleared. It contains no person.
- The names are drawn in `assets/fonts/LiberationSerif-Bold.ttf` (SIL OFL,
  licence beside it), handed to Pango **by file**: the production image
  (`node:20-bookworm-slim`) has no system fonts, so asking for a family name
  alone would draw boxes or nothing.
- A name too wide for the panel is shrunk, never cut off.
- **No photo:** the frame shows the employee's initials. A missing photo never
  stops a birthday from being posted. A stored photo that no longer decodes is
  treated the same way, so a broken file cannot make the scheduler retry all
  day.
- The first name is title-cased from the list (kept in capitals), and only the
  first letter of each word is raised: `O'RTOQBOY` → `O'rtoqboy`.

## The tag

`services/employees/birthdayText.js`, through `services/telegramMention.js`:
`@username` when there is one, else an inline mention by numeric id
(`tg://user?id=`), else the American name (or the first name) as plain text —
never broken markup.

## Exactly once per employee per day

The scheduled pass and "Send today's wishes now" work **per employee**, in
`service_runs('birthday', …)`:

- `employee:<day>:<id>` is claimed before the card is posted and released if
  the post fails, so a failure is retried on the scheduler's fast cadence
  **without re-posting the cards that already went out**;
- `employee:<day>:<id>:sent` is written once it is out, and is what makes a
  later pass skip that employee;
- a claim younger than ten minutes is a pass still posting and is left alone;
  an older one was left by a process that stopped mid-post (a deploy, a crash)
  and is released and taken over — otherwise that employee would get no card
  all day. **That is only safe because a card is abandoned three minutes after
  its claim** — the deadline starts with the claim, not with the send, so a
  pass that stalled reading the photo or drawing the card never sends it, and
  an `AbortSignal` cancels a send still under way, retries included (the
  Telegram client has no timeout of its own). A pass whose claim could have
  been taken over can never post after the new card;
- Telegram has no idempotency key for a photo and no way for a bot to ask
  whether its message landed, so two windows remain where a card can be posted
  twice: Telegram accepted it but the answer was lost (a timeout or abort
  after delivery, so the claim is released for the retry), or Telegram
  accepted it and the `:sent` write then failed. Both need a network or
  database failure at that exact moment. A duplicate card was chosen over a
  missed birthday — the same choice the earlier version made;
- **nothing marks the whole day as done**, so an employee added with today's
  birthday after the morning's cards went out still gets theirs on the next
  hourly tick.

`employee:<day>` (no id) was written by the version before this one, which sent
one message for the whole day; it is still honoured, so a deploy on such a day
does not wish anyone twice. "Congratulate selected" claims nothing — it is a
deliberate manual re-post.

## On the race boards too

Since 6 November 2026 the same card is shown on the office race boards
(`/dispatch`, `/dispatchteam`) once it is out: the JPEG that was posted is
handed to `services/grossRace/birthdays.js` right after `:sent` is written, and
the boards fetch it from `GET /api/gross-race/birthday-card/:key` for a day.
Only the scheduled pass and "Send today's wishes now" put a card there — never
"Congratulate selected". A failure on the boards' side never touches the post.
After a restart the last day's `:sent` keys bring the cards back
(`birthdayRestore.js`). The rules are in [`gross-race.md`](gross-race.md).

## Employees (Birthdays page)

The Users page's old **Dispatchers** filter read `bot_users.source`, which
nothing fills in, so it was always empty. It became **Company Employees**, and
since October 2026 it is the **Employees** tab of Communications → Birthdays,
beside the birthdays it is for (Telegram Users keeps a link to it): every
row of `employee_birthdays`, with the American name, the Telegram account
(username and/or user ID), the photo, and a **Card** preview drawn exactly as it
would be posted (rendered, never sent). Names, birthdays, adding and removing
employees stay on the Birthdays tab. API: `/api/company-employees`,
`admin.full_access`.

**Photos** are uploaded there (JPG, PNG or WEBP, at most 10 MB), re-encoded to
an 800 × 800 JPEG cropped to keep the face, and stored in `employee_photos` — a
table of their own, so the employee list never reads the bytes. **Photos and
real names are never committed to the repository.**

**Many at once** (owner, 30 November 2026: 86 employees, 4 with a photo, and
a folder of the rest): **Upload many photos** takes a ZIP — or many photos
chosen together — and reads it **in the browser** (`fflate`), so nothing
leaves the computer before Save. Each photo is matched to an employee by its
**file name** (`admin/src/pages/birthdays/photoMatch.js`): every word of the
employee's first and last name must be in it, in any order; apostrophes, case
and "o'g'li" / "qizi" do not count, the usual Uzbek spellings (KH = X, DJ = J,
YE = E…) are one name, a long word may be one letter off; a surname alone never
matches, two people who fit equally are left to choose, and one person's second
photo steps aside. Every match is shown with the photo and can be changed or
skipped. **Save** sends them one at a time through the same `PUT /:id/photo`
as the single upload, so each is checked and re-encoded exactly the same way;
an employee who already has a photo keeps it unless "Replace" is ticked, and a
photo that fails is named while the rest are saved
(`admin/src/pages/birthdays/BulkPhotoUpload.jsx`).

## Which Telegram account is whose — a suggestion, never a decision

The owner: "try to guess them from the Telegram users we already have; the ones
you can't guess, or get wrong, I will fill in." **Suggest Telegram accounts**
(`services/employees/telegramMatch.js`) matches employees against the accounts
the bot has seen (`bot_users` + `group_members`, bots left out):

- **never on a username** — a username can be changed and re-claimed
  ([`telegram-identity.md`](telegram-identity.md)); only the display name is
  compared;
- the display name is split at `|` and `/` and job words are dropped
  ("Tess Example | Dispatch" → *tess example*);
- **strong:** every word of a two-word American name in one part;
  **weak:** a one-word American name, or the Uzbek first name, as the first word
  of a part;
- a suggestion only when exactly **one** account matches at the employee's best
  level and that account is picked by exactly **one** employee — two people
  called Quinn suggest nothing.

A match is stored as `telegram_match = 'suggested'` and shown as **Suggested —
check**. **Confirm**, or saving the row, makes it `confirmed`; a suggestion pass
never overwrites a confirmed account and never offers one to somebody else.
Suggested accounts are tagged on the birthday as they stand — the owner chose
to correct wrong ones rather than to approve each one first.

## Tests

`tests/employeeBirthdayText.test.js` (the fixed caption, the tag, the names),
`tests/employeeTelegramMatch.test.js` (strict matching, never on a username),
`tests/employeeBirthdayCard.test.js` (the real card: size, photo in the frame,
the placeholder, a long name), `tests/employeeBirthdayWishService.test.js` (one
card per employee, the per-employee claim, a failed card retried alone, an
unreadable photo), `tests/employeeBirthdayRaceBoard.test.js` (the posted card
on the race boards, only after `:sent`), `tests/companyEmployeesRoutes.test.js`,
`tests/companyEmployeesPg.test.js` (a suggestion never overwrites a person; the
list never reads photo bytes; a photo goes with its employee — requires
`TEST_DATABASE_URL`), `admin/src/pages/birthdays/CompanyEmployeesTab.test.jsx`.
