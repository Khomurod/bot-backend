import React, { useState } from "react";
import SafetyMap from "./SafetyMap";
import { SHOW_MS, hasPlace } from "./safetyQueue";
import "./safety.css";

const TZ = "America/Chicago";

function when(at) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const time = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(date);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric" }).format(date);
  return `${day}, ${time} CT`;
}

const mph = (n) => (Number.isFinite(n) ? `${Math.round(n)} mph` : null);

/** The facts beside the clip, only those Samsara gave. */
export function eventFacts(event) {
  const facts = [["When", when(event.at)], ["Where", event.place ? `Near ${event.place}` : null]];
  const speed = mph(event.speedMph);
  const limit = mph(event.postedSpeedMph);
  if (speed) facts.push(["Speed", limit ? `${speed} (limit ${limit})` : speed]);
  if (Number.isFinite(event.gForce) && event.gForce > 0) facts.push(["Force", `${event.gForce.toFixed(2)} g`]);
  if (event.severity) facts.push(["Severity", String(event.severity)]);
  return facts.filter(([, value]) => value);
}

const NO_VIDEO = {
  pending: "The video is not uploaded yet. Samsara usually has it within a few minutes.",
  none: "Samsara has no road video for this event.",
  broken: "The video could not be played on this screen.",
};

/**
 * One Samsara safety event on a race screen (the owner's variant B,
 * 9 December 2026; docs/architecture/gross-race-safety-events.md):
 *
 * 1. `map` — the board gives way to a map that flies down to the place;
 * 2. `show` — the road camera's clip (muted) slides in on the left, the event,
 *    the driver, the truck, the facts and a small map on the right, with a bar
 *    counting down the 30 seconds;
 * 3. `leaving` — both slide away and the board is back.
 *
 * `example` marks the example page (/dispatch/examplesam) on screen, and
 * `show.again` an event the Display page asked to show once more, so a replay
 * is never taken for a new event.
 */
export default function SafetyOverlay({ show, example = false, videoStatus = null }) {
  const { event, map, stage } = show;
  const placed = hasPlace(event);
  // A clip that will not play (a token voided by a server restart, a lost connection) says so.
  const [broken, setBroken] = useState(false);
  const title = event.driver || (event.truck ? `Truck ${event.truck}` : "Driver not named");
  return (
    <div className={`gr-safety gr-safety--${stage}`} role="dialog" aria-label={`Samsara safety event: ${event.label}`}>
      {placed && (
        <div className="gr-safety-fly">
          <SafetyMap lat={event.lat} lng={event.lng} tiles={map} fly />
          <div className="gr-safety-where">
            <span className="gr-safety-where-tag">{event.label}</span>
            {event.place ? `Near ${event.place}` : "Samsara safety event"}
          </div>
        </div>
      )}
      <div className="gr-safety-split">
        <div className="gr-safety-cam">
          {event.video && !broken ? (
            <video src={event.video} muted autoPlay playsInline loop preload="auto" onError={() => setBroken(true)} />
          ) : (
            <p className="gr-safety-novideo">{broken ? NO_VIDEO.broken : NO_VIDEO[videoStatus] || NO_VIDEO.pending}</p>
          )}
          <span className="gr-safety-cam-tag">Road camera</span>
        </div>
        <aside className="gr-safety-side">
          <header className="gr-safety-head">
            <small>Samsara safety event</small>
            <b>{event.label}</b>
          </header>
          <div className="gr-safety-who">
            <b>{title}</b>
            {event.driver && event.truck && <span>Truck {event.truck}</span>}
          </div>
          <dl className="gr-safety-facts">
            {eventFacts(event).map(([name, value]) => (
              <React.Fragment key={name}><dt>{name}</dt><dd>{value}</dd></React.Fragment>
            ))}
          </dl>
          {placed && <SafetyMap lat={event.lat} lng={event.lng} tiles={map} className="gr-safety-mini" />}
        </aside>
        {stage === "show" && <div className="gr-safety-progress"><i style={{ animationDuration: `${SHOW_MS}ms` }} /></div>}
      </div>
      {(example || show.again) && (
        <div className="gr-safety-example">{example ? "Example: the latest Samsara event" : "Shown again"}</div>
      )}
    </div>
  );
}
