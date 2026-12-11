import React, { useEffect, useState } from "react";
import { createSafetyScreenLink, getSafetyScreenSettings, saveSafetyScreenSettings } from "../../../api";

/**
 * Settings → Gross Grand Prix → Samsara events on the screens (the owner,
 * 9 December 2026; docs/architecture/gross-race-safety-events.md).
 *
 * - The switch, and which kinds of event the screens show (unsafe parking is
 *   off from the start: nearly always at night, a parked truck).
 * - The SECRET screen link. The boards are public pages; a driver's video,
 *   name and place go only to a screen opened with this link. Making a new one
 *   stops the old one on every screen. The link is shown to full
 *   administrators only, and the Windows shortcuts below are built with it
 *   (`onKey`).
 * - The example page, /dispatch/examplesam: the newest event, played the way
 *   the screens play it; public since 11 December 2026 (the owner shares it).
 */
export function screenLinks(origin, key) {
  if (!key) return null;
  const q = `?screen=${encodeURIComponent(key)}`;
  return { dispatch: `${origin}/dispatch${q}`, dispatchteam: `${origin}/dispatchteam${q}` };
}

function Copyable({ label, text }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the text is on screen to select by hand */ }
  };
  return (
    <div style={{ margin: "6px 0 10px" }}>
      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{label}</div>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
        <code style={{ flex: 1, display: "block", padding: 10, borderRadius: 6, background: "rgba(0,0,0,0.35)", fontSize: 12, wordBreak: "break-all", userSelect: "all" }}>{text}</code>
        <button className="btn btn-ghost touch-target" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>
    </div>
  );
}

export default function SafetyScreensCard({ origin = window.location.origin, onKey = () => {} }) {
  const [view, setView] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const take = (next) => {
    setView(next);
    setDraft(next && next.ready ? { enabled: next.enabled, hidden: next.hiddenBehaviors } : null);
    onKey(next && next.link ? next.link.key : null);
  };

  useEffect(() => {
    getSafetyScreenSettings().then(take, (err) => setMessage(err.message || "Could not load the settings"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (action, done) => {
    setBusy(true);
    setMessage(null);
    try {
      take(await action());
      setMessage(done);
    } catch (err) {
      setMessage(err.message || "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const save = () => run(() => saveSafetyScreenSettings({ enabled: draft.enabled, hiddenBehaviors: draft.hidden }), "Saved.");
  const newLink = () => {
    const replacing = view.link.exists;
    if (replacing && !window.confirm("Make a new screen link? The old link stops showing events on every screen until you open the new one there.")) return;
    run(createSafetyScreenLink, replacing ? "New link made. Open it on both screens." : "Link made. Open it on both screens.");
  };
  const toggle = (behavior) => setDraft((d) => ({
    ...d, hidden: d.hidden.includes(behavior) ? d.hidden.filter((b) => b !== behavior) : [...d.hidden, behavior],
  }));

  const links = view && view.link ? screenLinks(origin, view.link.key) : null;
  return (
    <div className="ios-glass" style={{ padding: 20, marginBottom: 20 }}>
      <h3 style={{ marginTop: 0 }}>Samsara events on the screens</h3>
      <p style={{ color: "var(--text-muted)", fontSize: 13, marginTop: 0 }}>
        When Samsara catches a safety event, both race screens show it for about half a minute: a map flies to the
        place, then the road camera's video (muted, with a short chime) beside the driver, the truck and what happened.
        Then the board is back. Only screens opened with the secret link below show events: the boards themselves are public.
      </p>
      {!view && !message && <p>Loading…</p>}
      {view && !view.ready && <p>Not available yet: the database update for this feature has not run.</p>}
      {draft && (
        <>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 600 }}>
            <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
            Show Samsara events on the screens
          </label>
          <div style={{ margin: "12px 0 4px", fontWeight: 600, fontSize: 14 }}>Which events</div>
          <div style={{ display: "grid", gap: 6, gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
            {view.behaviors.map((b) => (
              <label key={b.behavior} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
                <input type="checkbox" checked={!draft.hidden.includes(b.behavior)} onChange={() => toggle(b.behavior)} disabled={!draft.enabled} />
                {b.label}
                <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{b.last30Days} in 30 days</span>
              </label>
            ))}
          </div>
          <button className="btn touch-target" style={{ marginTop: 12 }} onClick={save} disabled={busy}>Save</button>

          <h4 style={{ margin: "20px 0 6px" }}>Screen link</h4>
          {links ? (
            <>
              <Copyable label="Dispatchers' board" text={links.dispatch} />
              <Copyable label="Teams' board" text={links.dispatchteam} />
              <p style={{ fontSize: 13, color: "var(--text-muted)" }}>The Windows shortcuts below already use this link.</p>
            </>
          ) : (
            <p style={{ fontSize: 14 }}>
              {view.link.exists
                ? "A link exists but cannot be shown here (it was made under another server key). Make a new one to see it."
                : "No link yet, so no screen shows events."}
            </p>
          )}
          {view.link.canCreate ? (
            <button className="btn btn-ghost touch-target" onClick={newLink} disabled={busy}>
              {view.link.exists ? "Make a new link" : "Make the screen link"}
            </button>
          ) : (
            <p style={{ fontSize: 13, color: "var(--text-muted)" }}>A link cannot be stored: the server has no INTEGRATION_SECRET_KEY.</p>
          )}

          <h4 style={{ margin: "20px 0 6px" }}>See it</h4>
          <p style={{ fontSize: 14, marginTop: 0 }}>
            <a href={`${origin}/dispatch/examplesam`} target="_blank" rel="noreferrer">{origin}/dispatch/examplesam</a>
            {" "}plays the latest Samsara event on the dispatchers' board, again and again. Anyone with this link can open it,
            {" "}without signing in, and sees the latest real event: the driver, the truck, the place and the road video.
          </p>
        </>
      )}
      {message && <p role="status" style={{ fontSize: 14 }}>{message}</p>}
    </div>
  );
}
