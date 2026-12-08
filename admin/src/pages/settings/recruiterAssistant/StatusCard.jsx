import React from "react";

const MODE_LABELS = {
  off: "Off",
  shadow: "Shadow: reads and drafts, sends nothing",
  ask: "Ask me first: sends a draft only after your ✅",
  auto: "Auto: sends by itself when sure, asks your ✅ otherwise",
};

const MODE_SAVED = {
  off: "Switched off.",
  shadow: "Shadow mode is on.",
  ask: "Ask me first is on: drafts come to you in the Wenze bot with ✅ Send / ✖ Skip.",
  auto: "Auto is on: it sends by itself what it is sure of and tells you; the rest waits for your ✅.",
};

const SURE_STEPS = [70, 75, 80, 85, 90, 95, 100];

function workerLine(worker) {
  if (!worker) return "unknown";
  if (worker.running) {
    if (!worker.lastHeartbeatAt) return "starting";
    return `running (last report ${new Date(worker.lastHeartbeatAt).toLocaleTimeString()})`;
  }
  if (worker.restarting) return "restarting";
  return worker.blocked ? `not running: ${worker.blocked}` : "not running";
}

/** Card 1: the mode (Auto's confidence bar, migration 0121), pause, the worker and today's spend. */
export default function StatusCard({ view, settings, busy, save }) {
  const missing = view.missing || [];
  const modes = view.availableModes || ["off", "shadow"];
  const s = settings;
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>1. Mode</h3>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        {modes.map((mode) => (
          <label key={mode} style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="radio" name="ra-mode" value={mode} checked={s.mode === mode}
              disabled={busy || (mode !== "off" && missing.length > 0)}
              onChange={() => save({ mode }, MODE_SAVED[mode] || "Saved.")} />
            <span>{MODE_LABELS[mode] || mode}</span>
          </label>
        ))}
      </div>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
        <span>In Auto, send by itself only when at least</span>
        <select aria-label="How sure it must be to send by itself" className="form-input" style={{ maxWidth: 90 }}
          value={s.autoMinConfidence ?? 85} disabled={busy}
          onChange={(e) => save({ autoMinConfidence: Number(e.target.value) }, "Saved.")}>
          {SURE_STEPS.map((n) => <option key={n} value={n}>{n}%</option>)}
        </select>
        <span>sure; anything less, and every question, comes to you with ✅.</span>
      </label>
      {missing.length > 0 && (
        <div style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 8 }}>
          Before it can run:
          <ul style={{ margin: "4px 0 0 18px" }}>{missing.map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      )}
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
        <input type="checkbox" checked={s.paused} disabled={busy || s.mode === "off"}
          onChange={(e) => save({ paused: e.target.checked }, e.target.checked ? "Paused." : "Resumed.")} />
        <span>Paused (keeps the mode; nothing is decided until you resume)</span>
      </label>
      <div style={{ fontSize: 13, marginTop: 12 }}>
        <div>Worker: {workerLine(view.worker)}</div>
        <div>Spent today: ${Number(view.spentTodayUsd || 0).toFixed(2)} of ${Number(s.dailyBudgetUsd).toFixed(2)}</div>
      </div>
    </div>
  );
}
