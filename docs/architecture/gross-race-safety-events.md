# Samsara safety events on the Gross Grand Prix screens

**Read this before changing anything under `services/grossRace/safety*`,
`services/grossRace/screenKey.js`, `database/grossRaceSafety.js`,
`server/routes/grossRaceSafetyRoutes.js`, `admin/src/pages/grossRace/safety/`
or `admin/src/pages/settings/grossRace/SafetyScreensCard.jsx`.**

Related: [`gross-race.md`](gross-race.md) (the boards themselves, and why they
are public), [`samsara-settings-and-video-recovery.md`](samsara-settings-and-video-recovery.md)
(the Samsara key and the recovery this feature must not duplicate),
[`app-secrets.md`](app-secrets.md) (why only `INTEGRATION_SECRET_KEY`).

## What the owner asked for (9 December 2026)

When Samsara catches a safety event, both office screens (`/dispatch`,
`/dispatchteam`) leave the board with a nice transition and show the video
with the driver, the place and what happened. Of the three mock-ups the owner
was shown, variant **B**, "through the map":

1. the board gives way to a real map that starts wide and flies down to the
   place, the pin pulsing, with "Harsh braking · Near Amarillo, Texas";
2. the road camera's clip slides in on the left (muted), and on the right the
   event, the driver as Samsara named them, the truck, the time (Chicago), the
   place, the speed and posted limit, the g-force, and a small map; a bar
   counts down;
3. after 30 seconds both slide away and the board is back.

The owner's other choices: the **road camera only** (never the driver-facing
one), the video **muted** with the climb chime as the signal, **unsafe parking
hidden** by default, and **the 4 PM celebration is never interrupted**.

## Who may see it: the boards are public, the events are not

`/dispatch`, `/dispatchteam` and `GET /api/gross-race` need no sign-in
(gross-race.md). A driver's video, name and position must not ride on that.
So:

- **One exception, the owner's**: the example page `/dispatch/examplesam` is
  public since 11 December 2026 and shows the newest real event (below).
- **Only a screen opened with the secret screen link** (`/dispatch?screen=KEY`,
  `/dispatchteam?screen=KEY`) asks for events. Any other screen never asks,
  and looks exactly as before.
- The page sends the key in the `X-Screen-Key` header. `GET
  /api/gross-race/safety` answers **404** without it, with a key of the wrong
  shape (without touching the database), or with a key that does not match —
  the same answer as a route that does not exist.
- The key is 24 random bytes. The database keeps its **sha256**, checked in
  constant time, and an **encrypted copy under `INTEGRATION_SECRET_KEY` only**
  (never its `DATABASE_URL` fallback), so Settings can show the link again to a
  full administrator. Without that key no link can be made, and the page says
  so. A link made under another key still works on the screens; it just cannot
  be shown again (make a new one).
- **Making a new link stops the old one on every screen** at once (within the
  settings cache, a minute). The key is never logged.
- A clip's address carries its own token, `<expiry>.<signature>`, valid two
  hours and signed with a secret the process makes at start — never the key,
  which must not sit in request lines a proxy may log. A restart voids every
  token; a screen asks again within 30 seconds.
- The **map tiles** are the ones Live Locations uses (`MAP_TILE_URL`, else
  OpenStreetMap). That address is otherwise only given to signed-in admins; a
  keyed screen gets it too.

## Where the event and its clip come from

- **The event**: `driver_safety_events`, which the separate
  `samsara-integration` service writes before it sends any alert. Read here,
  never written. The screens' route reads the last 30 minutes at most once every
  30 seconds however many screens ask, and **only while a keyed screen asks**
  (no timer). An index on `occurred_at` came with migration 0125.
- **The clip**: that table keeps no media reference on purpose (a signed
  address is a credential). `services/grossRace/safetyClips.js` finds it in
  Samsara with the app's own Samsara settings (`getSamsaraConfig`):
  `/fleet/safety-events` around the event for its truck (a v2 speeding event,
  whose id is a UUID: `/safety-events?safetyEventIds=`), then the camera's
  `/cameras/media` list. **GET only. This app never asks a camera for
  footage**: that is samsara-integration's recovery's job, once per event, and
  a second request is the duplicate it was built to prevent.
- **Road camera only**: a row marked driver-facing is never taken, and neither
  is a row whose camera is not named (it could be the cab). Only Samsara's own
  hosts over https (the list samsara-integration accepts).
- The clip is **downloaded once** into a private temporary folder
  (`wenze-race-safety` in the system temp, mode 700, cleared of its own files at
  first use), at most `maxVideoMegabytes` (Samsara settings, 25 MB), and served
  from there with byte ranges and `no-store`. The newest six are kept. The
  signed Samsara address never leaves the server, and logs name a status or a
  host, never an address.
- **An event reaches the screens only once its clip is here.** Not there yet:
  looked for again every minute, for twenty minutes after the event (late clips
  took about six minutes in November 2026); then the event is never shown.
- **The place**: the town from the coordinates (`services/geocoder.js`, once
  per event, eight seconds at most). Without one the place line is left out.

Numbers on 9 December 2026 (last 30 days): about 17 events a day, about 10
between 7 AM and 7 PM; following distance 6 a day, unsafe parking 5.5 (mostly
at night), harsh turn 2.4, harsh braking 2.3, crash and forward collision
warning under one every three days. 68 events needed the recovery, all got
their clip, on average after about six minutes.

## On the screen (`admin/src/pages/grossRace/safety/`)

- `useSafetyEvents` asks every 10 seconds (only with a key; the server
  answers from memory between its own 30-second reads) and shows each event
  **once per tab**, oldest first, remembered in `sessionStorage` so the board's
  own reload after a deploy does not replay them.
- **Order**: the 4 PM celebration, its video and the sound test go first; an
  event also waits for a birthday or a climb card already on screen; a birthday
  and a climb card wait for an event. The page does not reload itself for a new
  build while an event is on.
- The show (`safetyQueue.js`): the map 4.5 s (skipped when the event has no
  position), the clip 30 s, the way out 0.8 s. The map starts wide and flies
  in once its tiles are there (at most 1.2 s later); with reduced motion it
  opens close in.
- Leaflet and the show's code load only when an event is first shown (a lazy
  chunk), as the 3D car does.

## The example page: `/dispatch/examplesam`

The owner wanted to see it with real data before any screen shows it: the
dispatchers' board, and **the newest Samsara event of all** (whatever is
hidden), played the same way, again and again, eight seconds of board between.
"Example: the latest Samsara event" is on screen throughout.

- It is the one path under `/dispatch/` that is not the retired Dispatch
  Center: `server/api.js` serves it before `/dispatch/*` meets its 410.
- **Public, by the owner's decision (11 December 2026)**: "it should work even
  if I did not sign in; I send this link to anyone so they can see what it will
  look like." Until then it needed a signed-in full admin. So anyone with the
  link (and the path is easy to guess) sees **the newest real event**: the
  driver's name as Samsara gave it, the truck, the place on the map, the facts
  and the road video. Only that one event: the screens' own events, the link's
  key and the settings stay behind the key or the full-admin sign-in.
- `GET /api/gross-race/safety/latest` holds one answer for 30 seconds however
  many people open the page, so a shared link costs the database one read in
  30 seconds. It waits for the newest event's clip once; without one it shows
  the event with "The video is not uploaded yet" or "Samsara has no road video
  for this event".

## Communications → Display (the owner, 9 December 2026)

A page of its own for the screens, full admins only:

- **"Show the latest Samsara event"** (`POST /api/gross-race/safety/replay`):
  the newest event of the kinds the screens show whose road clip can be had
  (the three newest tried, each clip waited for once), put to every keyed
  screen for three minutes. Each screen shows it next, once per order (the
  order's id is remembered in the tab), even if it showed that event before,
  marked "Shown again", and still after the 4 PM celebration. Refused in plain
  words when the feature is off, no event is recorded, or none of the newest
  has a road video yet. The order lives in the server's memory: a restart
  forgets it, which costs at most one press.
- **The screens** (`GET /api/gross-race/safety/screens`): when each board,
  opened with the link, last asked (it sends `view` with each poll); "on" when
  within the last minute. In memory, so "not seen since the server started"
  after a deploy until the screens ask again.

## Settings → Gross Grand Prix → Samsara events on the screens

Full admins (`admin.full_access`, like the celebration video): the switch (on
by default), which kinds of event (each with its count in the last 30 days;
the list holds what to HIDE, so a label Samsara adds later shows by default),
the screen link for both boards with Copy, "Make a new link" after a
confirmation, and the example page's link. The Windows shortcut commands on
the same tab carry the link once there is one.

## Files

| | |
|---|---|
| `database/migrations/0125_gross_race_safety_screens.sql` | the settings row, the `occurred_at` index |
| `database/grossRaceSafety.js` | the row, the reads of `driver_safety_events` |
| `services/grossRace/safetyLabels.js` | names of behaviours, which are shown (pure) |
| `services/grossRace/screenKey.js` | the link's key, its hash and encrypted copy, clip tokens |
| `services/grossRace/safetyClips.js` | finding, downloading and keeping the road clips |
| `services/grossRace/safetyFeed.js` | what a keyed screen and the example page are told |
| `server/routes/grossRaceSafetyRoutes.js` | the routes above |
| `admin/src/pages/grossRace/safety/` | the queue (pure), the hook, the show, the map, the example note |
| `admin/src/pages/settings/grossRace/SafetyScreensCard.jsx` | the settings card |
| `admin/src/pages/DisplayPage.jsx` | Communications → Display |

## Tests

```
node --test tests/grossRaceSafetyClips.test.js tests/grossRaceScreenKey.test.js tests/grossRaceSafetyFeed.test.js tests/grossRaceSafetyRoutes.test.js tests/api-surface.test.js
node --test tests/grossRaceSafetyPg.test.js   # requires TEST_DATABASE_URL
npm test --prefix admin -- --run src/pages/grossRace/safety src/pages/settings src/pages/DisplayPage.test.jsx src/App.test.jsx
```
