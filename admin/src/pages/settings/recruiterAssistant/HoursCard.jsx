import React, { useEffect, useState } from "react";

const DAYS = [
  ["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"],
  ["fri", "Friday"], ["sat", "Saturday"], ["sun", "Sunday"],
];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function toRows(schedule) {
  return DAYS.map(([key]) => {
    const w = schedule?.[key];
    return { key, on: Boolean(w), from: w?.from || "06:00", to: w?.to || "21:00" };
  });
}

/** Card 6: working hours, the Claude model, the daily limit and draft messages. */
export default function HoursCard({ view, settings, busy, save }) {
  const [rows, setRows] = useState(toRows(settings.schedule));
  const [timezone, setTimezone] = useState(settings.timezone);
  const [model, setModel] = useState(settings.model);
  const [budget, setBudget] = useState(String(settings.dailyBudgetUsd));
  const [cap, setCap] = useState(String(settings.hourlySendCap ?? 20));
  const [wait, setWait] = useState(String(settings.approvalMinutes ?? 120));
  useEffect(() => {
    setRows(toRows(settings.schedule));
    setTimezone(settings.timezone);
    setModel(settings.model);
    setBudget(String(settings.dailyBudgetUsd));
    setCap(String(settings.hourlySendCap ?? 20));
    setWait(String(settings.approvalMinutes ?? 120));
  }, [settings.schedule, settings.timezone, settings.model, settings.dailyBudgetUsd,
    settings.hourlySendCap, settings.approvalMinutes]);

  const update = (i, patch) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const rowsOk = rows.every((r) => !r.on || (TIME.test(r.from) && TIME.test(r.to) && r.from < r.to));
  const budgetOk = /^\d{1,3}(\.\d{1,2})?$/.test(budget) && Number(budget) >= 1 && Number(budget) <= 100;
  const capOk = /^\d{1,2}$/.test(cap) && Number(cap) >= 1 && Number(cap) <= 60;
  const waitOk = /^\d{2,4}$/.test(wait) && Number(wait) >= 10 && Number(wait) <= 1440;
  const ok = rowsOk && budgetOk && capOk && waitOk && timezone.trim();

  const submit = () => {
    const schedule = {};
    for (const r of rows) schedule[r.key] = r.on ? { from: r.from, to: r.to } : null;
    save({
      schedule, timezone: timezone.trim(), model, dailyBudgetUsd: Number(budget),
      hourlySendCap: Number(cap), approvalMinutes: Number(wait),
    }, "Saved.");
  };

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>6. Hours, model and money</h3>
      <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 0 }}>
        Outside these hours nothing is decided. When the hours start, it reads what came in overnight and handles
        it in order; a chat you already answered yourself is left alone.
      </p>
      <table className="data-table" style={{ maxWidth: 460 }}>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key}>
              <td>
                <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input type="checkbox" checked={r.on} disabled={busy} onChange={(e) => update(i, { on: e.target.checked })} />
                  {DAYS[i][1]}
                </label>
              </td>
              <td><input aria-label={`${DAYS[i][1]} from`} className="form-input" style={{ maxWidth: 90 }} value={r.from}
                disabled={busy || !r.on} onChange={(e) => update(i, { from: e.target.value })} /></td>
              <td><input aria-label={`${DAYS[i][1]} to`} className="form-input" style={{ maxWidth: 90 }} value={r.to}
                disabled={busy || !r.on} onChange={(e) => update(i, { to: e.target.value })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="form-group" style={{ marginTop: 12 }}>
        <label htmlFor="ra-tz">Time zone</label>
        <input id="ra-tz" className="form-input" style={{ maxWidth: 240 }} value={timezone} disabled={busy}
          onChange={(e) => setTimezone(e.target.value)} />
      </div>
      <div className="form-group">
        <label htmlFor="ra-model">Claude model</label>
        <select id="ra-model" className="form-input" style={{ maxWidth: 420 }} value={model} disabled={busy}
          onChange={(e) => setModel(e.target.value)}>
          {(view.models || []).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </div>
      <div className="form-group">
        <label htmlFor="ra-budget">Daily limit, US dollars</label>
        <input id="ra-budget" className="form-input" style={{ maxWidth: 120 }} inputMode="decimal" value={budget}
          disabled={busy} onChange={(e) => setBudget(e.target.value.replace(/[^\d.]/g, ""))} />
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
          At the limit it stops asking Claude until tomorrow and tells you once.
        </div>
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        <div className="form-group">
          <label htmlFor="ra-cap">Ask me first: at most this many sends an hour</label>
          <input id="ra-cap" className="form-input" style={{ maxWidth: 100 }} inputMode="numeric" value={cap}
            disabled={busy} onChange={(e) => setCap(e.target.value.replace(/[^\d]/g, ""))} />
        </div>
        <div className="form-group">
          <label htmlFor="ra-wait">A draft waits for your ✅ (minutes)</label>
          <input id="ra-wait" className="form-input" style={{ maxWidth: 100 }} inputMode="numeric" value={wait}
            disabled={busy} onChange={(e) => setWait(e.target.value.replace(/[^\d]/g, ""))} />
        </div>
      </div>
      <button className="btn btn-primary" disabled={busy || !ok} onClick={submit}>Save</button>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 14 }}>
        <input type="checkbox" checked={settings.notifyDrafts} disabled={busy}
          onChange={(e) => save({ notifyDrafts: e.target.checked }, "Saved.")} />
        <span>Send me every draft in the Wenze bot (questions that need you always come)</span>
      </label>
      {settings.model !== "cascade" && settings.model !== "claude-haiku-5-5" && (
        <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
          <input type="checkbox" checked={Boolean(settings.cascadeTrial)} disabled={busy}
            onChange={(e) => save({ cascadeTrial: e.target.checked }, e.target.checked
              ? "Trial on: Haiku is asked alongside and only recorded. See \"What the models cost\"."
              : "Trial off.")} />
          <span>Trial of &quot;cheapest first&quot;: also ask Haiku on every decision and only record what it would
            have done (costs a little; nothing it says is sent)</span>
        </label>
      )}
    </div>
  );
}
