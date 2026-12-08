import React from "react";

const NAMES = {
  "claude-haiku-5-5": "Haiku",
  "claude-sonnet-5-5": "Sonnet",
  "claude-opus-5-5": "Opus",
};
const TIER_WORDS = { 1: "Haiku was enough", 2: "went up to Sonnet", 3: "went up to Opus" };

const usd = (n) => `$${Number(n || 0).toFixed(2)}`;
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "–");

/**
 * Card: what the models decided and cost in the last 7 days (migration 0122),
 * where "cheapest first" settled, and the trial's numbers: how often Haiku
 * alone would have been enough, whether it agreed with the chosen model, and
 * the estimated cost had the cascade been on.
 */
export default function ModelStatsCard({ view }) {
  const s = view.modelStats;
  if (!s) return null;
  const t = s.trial || {};
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>What the models cost (last {s.days} days)</h3>
      {(s.byModel || []).length === 0 ? <div className="muted">Nothing decided yet.</div> : (
        <table className="data-table">
          <thead><tr><th>Model (last to answer)</th><th>Decisions</th><th>Cost</th></tr></thead>
          <tbody>
            {s.byModel.map((m) => (
              <tr key={m.model}><td>{NAMES[m.model] || m.model}</td><td>{m.decisions}</td><td>{usd(m.costUsd)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {(s.cascade || []).length > 0 && (
        <div style={{ marginTop: 10, fontSize: 13 }}>
          Cheapest first: {s.cascade.map((c) => `${TIER_WORDS[c.tiers] || `${c.tiers} models`}: ${c.decisions} (${usd(c.costUsd)})`).join("; ")}.
        </div>
      )}
      {t.compared > 0 && (
        <div style={{ marginTop: 10, fontSize: 13 }}>
          <div><strong>Trial:</strong> {t.compared} decisions compared with Haiku.</div>
          <div>Haiku alone would have decided {t.haikuAlone} ({pct(t.haikuAlone, t.compared)}); of those it chose the
            same as your model {t.haikuAloneAgreed} times ({pct(t.haikuAloneAgreed, t.haikuAlone)}).</div>
          <div>Your model cost {usd(t.chosenCostUsd)}; with &quot;cheapest first&quot; it would have been about{" "}
            {usd(t.estimatedCascadeCostUsd)} (the trial itself cost {usd(t.haikuCostUsd)}; Opus not counted).</div>
        </div>
      )}
    </div>
  );
}
