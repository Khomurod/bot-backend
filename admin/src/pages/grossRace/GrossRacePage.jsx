import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { getGrossRace } from "../../api/grossRace";
import useVisibleInterval from "../../utils/useVisibleInterval";
import useFullscreen from "./useFullscreen";
import { EVENT_LIMIT, FLASH_MS, raceEvents } from "./raceEvents";
import { bannerView, ranked, SPOTLIGHT } from "./raceView";
import RaceHeader from "./RaceHeader";
import RaceRules from "./RaceRules";
import RaceTrack from "./RaceTrack";
import RaceSidebar from "./RaceSidebar";
import RaceList from "./RaceList";
import RaceTicker from "./RaceTicker";
import CelebrationOverlay from "./celebration/CelebrationOverlay";
import { CELEBRATION_MS, celebrationTick, celebrationWinner } from "./celebration/celebrationTime";
import { preloadCar } from "./celebration/carScene";
import CelebrationVideo from "./celebration/CelebrationVideo";
import useCelebrationVideo from "./celebration/useCelebrationVideo";
import { catchUpDay, caughtUp, markCaughtUp } from "./celebration/catchUp";
import { chunkOf, lastReloadAt, markBooted, markReload, noteServed, shouldReload, tabStorage } from "./pageVersion";
import SoundTestOverlay from "./soundTest/SoundTestOverlay";
import useSoundTest from "./soundTest/useSoundTest";
import RankUpOverlay from "./rankUp/RankUpOverlay";
import useRankUp from "./rankUp/useRankUp";
import BirthdayOverlay from "./birthday/BirthdayOverlay";
import useBirthdays from "./birthday/useBirthdays";
import useSafetyEvents from "./safety/useSafetyEvents";
import { screenKeyFrom } from "./safety/safetyQueue";
import SafetyExampleNote from "./safety/SafetyExampleNote";
import "./grossRace.css";
import "./dispatchersBoard.css";

/**
 * The Gross Grand Prix: this week's gross race for the office screens.
 * /dispatchteam shows the dispatch teams, /dispatch the dispatchers.
 * Ported from the race design the owner approved (October 2026).
 *
 * The server reads Datatruck and holds the week (services/grossRace/feed.js);
 * this page polls it every 30 seconds while the tab is visible (so a load is on
 * screen within a minute of the server reading it), every few seconds while the
 * server is still reading the week. The race feed and the banner
 * come from comparing one reading with the last, here, as in the design.
 *
 * Both boards show everybody on one screen. The dispatchers' board gives its
 * top five the race lanes and lists everybody else beside them, with the race
 * feed along the bottom (the owner, 12 November 2026; until then it showed
 * five at a time and turned every ten seconds). The teams' board has a lane
 * for every team, and the podium and the feed in its sidebar.
 *
 * At 4:00 PM in Chicago, every day, the leader is celebrated for twelve seconds
 * over a 3D car (celebration/). `?celebrate` in the address shows it at once,
 * to preview it without waiting for four o'clock. On /dispatchteam only, the
 * company's video follows the car, when the server has one (celebration/
 * CelebrationVideo), and the "Test sound" button runs the celebration and then
 * a clip with sound, and says what the screen can do (soundTest/).
 *
 * A racer who climbs gets a chime and a big card in the middle of the screen
 * for seven seconds, on both boards (rankUp/; the owner, 6 November 2026), and
 * /dispatch's "Test sound" button shows the card with the chime.
 *
 * Today's birthdays — an employee with the card that went to Telegram, a driver
 * with their truck — follow the Telegram post within one poll, fifteen seconds
 * each, once per tab (birthday/). The 4 PM celebration, the video, the sound
 * test and a climb card go first; a climb waits while a birthday is on.
 *
 * A Samsara safety event (safety/; the owner, 9 December 2026) takes the
 * screen for about half a minute: a map flies to the place, then the road
 * clip beside the driver, the truck and the facts. Only on a screen opened
 * with the secret link (`?screen=…`): the board itself is public. It waits for
 * the celebration, the video, the sound test, a birthday or a climb card on
 * screen; a birthday and a climb wait for it. `example` is /dispatch/examplesam,
 * which replays the newest event for a signed-in administrator.
 *
 * Every answer also names the build of this page the server hands out; a
 * screen running an older one reloads itself (pageVersion.js), so a code
 * update reaches the office screens without anyone touching them.
 */

const POLL_MS = 30_000;
const DEFAULT_TZ = "America/Chicago";
const WARMING_POLL_MS = 5_000;
const OFFLINE = "No connection to the server";
const NO_BANNER = { current: null, shown: null };
// The build this screen is running: the chunk Vite put this module in.
const OWN_CHUNK = chunkOf(import.meta.url);
const reloadPage = () => window.location.reload();
// Leaflet and the show's code load only when an event is first shown.
const SafetyOverlay = lazy(() => import("./safety/SafetyOverlay"));
const screenKeyHere = () => (typeof window === "undefined" ? null : screenKeyFrom(window.location.search));

export default function GrossRacePage({ view, ownChunk = OWN_CHUNK, reload = reloadPage, example = false }) {
  const [data, setData] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [events, setEvents] = useState([]);
  const [flashUntil, setFlashUntil] = useState({});
  const [banner, setBanner] = useState({ current: null, shown: null });
  const [celebration, setCelebrationState] = useState(null);
  // Mirrors `celebration` the moment it is set, for the reload check, which
  // runs in the same pass and would otherwise see the state before it changed.
  const celebrating = useRef(false);
  const setCelebration = useCallback((value) => {
    celebrating.current = Boolean(value);
    setCelebrationState(value);
  }, []);
  const celebratedOn = useRef(null);
  const preloading = useRef(false);
  const preview = useRef(typeof window !== "undefined" && new URLSearchParams(window.location.search).has("celebrate"));
  const reloading = useRef(false);
  const otherBuild = useRef(null); // a build the server named that is not ours, and how many times in a row
  const last = useRef(null);
  const fullscreen = useFullscreen();
  // The video after the celebration is the teams' board's alone (the owner,
  // 16 October 2026): /dispatch keeps the car only; its Test sound is the climb chime (rankUp/).
  const withVideo = view === "teams";
  const sound = useSoundTest({ race: data && data.race, celebration, setCelebration, enabled: withVideo });
  const video = useCelebrationVideo({ enabled: withVideo, available: Boolean(data && data.video), celebration, testing: sound.active });
  const [screenKey] = useState(screenKeyHere);
  // A safety event waits for the celebration, its video, the sound test, and a birthday or climb already on screen.
  const safety = useSafetyEvents({
    screenKey: example ? null : screenKey,
    view,
    example,
    isBusy: () => celebrating.current || sound.active.current || video.active.current
      || birthday.active.current || rankUp.showing.current,
  });
  // Birthdays wait for anything else that holds the screen; a climb waits for a birthday.
  const birthday = useBirthdays({
    isBusy: () => celebrating.current || sound.active.current || video.active.current || rankUp.showing.current
      || safety.active.current,
  });
  // A climb: never over the celebration, the video, the sound test, a birthday or a safety event.
  const rankUp = useRankUp({
    isBusy: () => celebrating.current || sound.active.current || video.active.current || birthday.active.current
      || safety.active.current,
    probeOnLoad: !withVideo,
  });
  const { offer: offerRankUp, clear: clearRankUp } = rankUp;

  const load = useCallback(async () => {
    let next;
    try {
      next = await getGrossRace(view);
    } catch {
      setData((held) => (held && held.race
        ? { ...held, status: "stale", error: OFFLINE }
        : { ...(held || {}), status: "error", error: OFFLINE, race: null }));
      return;
    }
    otherBuild.current = noteServed(otherBuild.current, next.page, ownChunk);
    setData(next);
    const weekStart = next.week ? next.week.start : null;
    if (last.current && last.current.weekStart !== weekStart) {
      // A new week is a new race: last week's feed, flashes and banner end with it.
      last.current = null;
      setEvents([]);
      setFlashUntil({});
      setBanner({ current: null, shown: null });
      clearRankUp();
    }
    if (!next.race) return;
    const order = ranked(next.race);
    const previous = last.current ? last.current.order : null;
    last.current = { weekStart, order };
    const at = Date.now();
    const change = raceEvents(previous, order, at);
    if (change.events.length) setEvents((held) => [...change.events, ...held].slice(0, EVENT_LIMIT));
    if (change.flashed.length) {
      setFlashUntil((held) => ({ ...held, ...Object.fromEntries(change.flashed.map((id) => [id, at + FLASH_MS])) }));
    }
    if (change.banner) setBanner({ current: change.banner, shown: bannerView(change.banner) });
    offerRankUp(change.events, at);
  }, [view, ownChunk, offerRankUp, clearRankUp]);

  // Mounted: the page's boot watchdog (admin/index.html) stands down.
  useEffect(() => { markBooted(); }, []);

  useEffect(() => {
    document.title = `Gross Grand Prix · ${view === "teams" ? "Teams" : "Dispatchers"}`;
    load();
  }, [view, load]);

  useVisibleInterval(load, data && data.status === "loading" ? WARMING_POLL_MS : POLL_MS);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  // 4:00 PM: celebrate the leader once a day; fetch the car in the minutes before.
  useEffect(() => {
    const tz = (data && data.week && data.week.tz) || DEFAULT_TZ;
    const tick = celebrationTick(now, tz, celebratedOn.current, data && data.race);
    if (tick.preload && !preloading.current) {
      preloading.current = true;
      preloadCar().catch(() => { preloading.current = false; });
    }
    if (!tick.winner) return;
    celebratedOn.current = tick.day;
    setCelebration({ winner: tick.winner, until: now + CELEBRATION_MS });
  }, [now, data, setCelebration]);

  // The day the video went live, a screen that missed 4 PM celebrates once
  // (celebration/catchUp.js); on /dispatchteam once the server has the video.
  useEffect(() => {
    if (!data || !data.race || celebrating.current || sound.active.current) return;
    const day = catchUpDay(now, (data.week && data.week.tz) || DEFAULT_TZ);
    if (!day || celebratedOn.current === day || (withVideo && !data.video)) return;
    const winner = celebrationWinner(data.race);
    if (!winner) return;
    celebratedOn.current = day;
    const storage = tabStorage();
    if (caughtUp(storage, day)) return;
    markCaughtUp(storage, day);
    setCelebration({ winner, until: Date.now() + CELEBRATION_MS });
  }, [now, data, withVideo, sound.active, setCelebration]);

  useEffect(() => {
    if (!preview.current || !data || !data.race) return;
    preview.current = false;
    const winner = celebrationWinner(data.race);
    if (winner) setCelebration({ winner, until: Date.now() + CELEBRATION_MS });
  }, [data, setCelebration]);

  useEffect(() => {
    if (celebration && now >= celebration.until) setCelebration(null);
  }, [now, celebration, setCelebration]);

  const endRankUp = rankUp.tick;
  useEffect(() => { endRankUp(now); }, [now, endRankUp]);

  const safetyTick = safety.tick;
  useEffect(() => { safetyTick(now); }, [now, safetyTick]);

  const nextBirthday = birthday.tick;
  const birthdays = data && data.birthdays;
  useEffect(() => { nextBirthday(birthdays, now); }, [now, birthdays, nextBirthday]);

  // A newer build of this page is out: reload, unless now is a bad moment.
  useEffect(() => {
    if (reloading.current || !data || !data.page) return;
    const tz = (data.week && data.week.tz) || DEFAULT_TZ;
    const storage = tabStorage();
    const due = shouldReload({
      own: ownChunk, served: data.page, confirmations: otherBuild.current && otherBuild.current.name === data.page ? otherBuild.current.count : 0,
      now, tz,
      celebrating: celebrating.current || sound.active.current || video.active.current || rankUp.showing.current
        || birthday.active.current || safety.active.current,
      lastReloadAt: lastReloadAt(storage),
    });
    if (!due) return;
    reloading.current = true;
    markReload(storage, now);
    reload();
  }, [data, now, ownChunk, reload, sound.active, video.active, rankUp.showing, birthday.active, safety.active]);

  return (
    <div className={`gross-race gross-race--${view}`}>
      <RaceHeader view={view} data={data} now={now} fullscreen={fullscreen} onSoundTest={withVideo ? sound.start : rankUp.test} />
      <RaceRules view={view} data={data} />
      {view === "teams" ? (
        <div className="gr-body">
          <RaceTrack view={view} data={data} now={now} flashUntil={flashUntil} banner={rankUp.card ? NO_BANNER : banner} />
          <RaceSidebar data={data} now={now} events={events} />
        </div>
      ) : (
        <>
          <div className="gr-body gr-body--spotlight">
            <RaceTrack view={view} data={data} now={now} flashUntil={flashUntil} banner={rankUp.card ? NO_BANNER : banner}
              limit={SPOTLIGHT} />
            <RaceList data={data} now={now} flashUntil={flashUntil} />
          </div>
          <RaceTicker now={now} events={events} />
        </>
      )}
      {rankUp.card && !celebration && !video.stage && !sound.test && <RankUpOverlay card={rankUp.card} />}
      {birthday.current && !celebration && !video.stage && !sound.test && (
        <BirthdayOverlay key={birthday.current.key} birthday={birthday.current} />
      )}
      {safety.show && !celebration && !video.stage && !sound.test && (
        <Suspense fallback={null}>
          <SafetyOverlay key={safety.show.plan.until} show={safety.show} example={example}
            videoStatus={safety.example && safety.example.videoStatus} />
        </Suspense>
      )}
      {example && safety.example && safety.example.status !== "ready" && <SafetyExampleNote state={safety.example} />}
      {celebration && <CelebrationOverlay winner={celebration.winner} view={view} onCar={sound.noteCar} />}
      {video.stage && <CelebrationVideo playing={video.stage === "playing"} onDone={video.done} />}
      {sound.test && sound.test.stage === "video" && (
        <SoundTestOverlay autoplay={sound.autoplay} car={sound.test.car} onClose={sound.close} />
      )}
    </div>
  );
}

