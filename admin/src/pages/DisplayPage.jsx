import React, { useCallback, useEffect, useState } from "react";
import { getSafetyScreens, replayLatestSafetyEvent } from "../api";
import useVisibleInterval from "../utils/useVisibleInterval";

/**
 * Communications → Display: the office race screens (/dispatch, /dispatchteam)
 * from the admin panel (the owner, 9 December 2026).
 *
 * - **Show the latest Samsara event**: the newest event of the kinds the
 *   screens show, with its road video, once more on every screen opened with
 *   the secret link, within about ten seconds (after the 4 PM celebration if it
 *   is on). docs/architecture/gross-race-safety-events.md.
 * - **The screens**: when each board, opened with the link, last asked the
 *   server. A screen opened without the link never asks, so it is not listed.
 *
 * The link itself, which events show and the Windows shortcuts are on
 * Settings → Gross Grand Prix.
 */
const ONLINE_MS = 60_000;
const BOARDS = [["dispatchers", "Dispatchers' board (/dispatch)"], ["teams", "Teams' board (/dispatchteam)"]];
const TZ = "America/Chicago";

function ago(iso, now) {
  if (!iso) return null;
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 90) return `${seconds} s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

function eventLine(event) {
  const when = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    .format(new Date(event.at));
  const who = [event.driver, event.truck ? `Truck ${event.truck}` : null].filter(Boolean).join(", ");
  return `${event.label}${who ? `: ${who}` : ""}, ${when} CT${event.place ? `, near ${event.place}` : ""}`;
}

export function ScreensStatus({ screens, now }) {
  return (
    <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 8 }}>
      {BOARDS.map(([view, label]) => {
        const at = screens && screens[view];
        const online = at && now - Date.parse(at) < ONLINE_MS;
        return (
          <li key={view} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 14 }}>
            <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "50%", background: online ? "var(--success, #22a06b)" : "var(--text-muted, #888)" }} />
            <strong>{label}</strong>
            <span style={{ color: "var(--text-muted)" }}>
              {at ? `${online ? "on" : "last seen"}, asked ${ago(at, now)}` : "not seen since the server started"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export default function DisplayPage() {
  const [screens, setScreens] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const refresh = useCallback(async () => {
    try {
      const answer = await getSafetyScreens();
      setScreens(answer.screens || null);
    } catch { /* the list keeps what it had */ }
    setNow(Date.now());
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useVisibleInterval(refresh, 10_000);

  const showLatest = async () => {
    setBusy(true);
    setResult(null);
    try {
      const answer = await replayLatestSafetyEvent();
      if (answer.screens) setScreens(answer.screens);
      setResult({ type: "success", text: `Sent to the screens: ${eventLine(answer.replay.event)}. They show it within about 10 seconds.` });
    } catch (err) {
      setResult({ type: "error", text: err.message || "Could not show the event" });
    } finally {
      setBusy(false);
      setNow(Date.now());
    }
  };

  const anyOnline = screens && BOARDS.some(([view]) => screens[view] && now - Date.parse(screens[view]) < ONLINE_MS);
  return (
    <div>
      <div className="page-header">
        <h2>Display</h2>
        <p>The office race screens: show a Samsara event on them again, and see which screens are on.</p>
      </div>
      <div className="ios-glass" style={{ padding: 20, marginBottom: 20 }}>
        <h3 style={{ marginTop: 0 }}>Samsara events</h3>
        <p style={{ color: "var(--text-muted)", fontSize: 14, marginTop: 0 }}>
          Shows the newest Samsara event (of the kinds the screens show, with its road video) once more on every
          screen opened with the secret link: the map, the video and the driver's details, for about half a minute.
        </p>
        <button className="btn touch-target" onClick={showLatest} disabled={busy}>
          {busy ? "Finding the video…" : "Show the latest Samsara event"}
        </button>
        {result && <div className={`alert alert-${result.type}`} role="status" style={{ marginTop: 12 }}>{result.text}</div>}
        {screens && !anyOnline && (
          <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 0 }}>
            No screen opened with the secret link is on right now, so nothing will show. Make the link on
            {" "}<a href="#settings/grossrace">Settings → Gross Grand Prix</a> and open it on the screens.
          </p>
        )}
      </div>
      <div className="ios-glass" style={{ padding: 20 }}>
        <h3 style={{ marginTop: 0 }}>Screens</h3>
        <ScreensStatus screens={screens} now={now} />
        <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 0 }}>
          Only a board opened with the secret link is listed. To see the show here without a screen, open
          {" "}<a href="/dispatch/examplesam" target="_blank" rel="noreferrer">/dispatch/examplesam</a>.
        </p>
      </div>
    </div>
  );
}
