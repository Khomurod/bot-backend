import React from "react";

const ACTIONS = {
  reply: "Would reply",
  post_hiring: "Would post to HIRING",
  ask_owner: "Needs you",
  silent: "Nothing to send",
};
const OUTCOMES = {
  filtered: "Dropped by the rules",
  budget_reached: "Daily limit reached",
  error: "Problem",
};

const STATUS = {
  awaiting: "waiting for your ✅", approved: "approved", sending: "sending", sent: "sent",
  failed: "not sent", rejected: "skipped", expired: "too late", stale: "chat moved on",
};

function what(e) {
  if (e.outcome !== "decided") return OUTCOMES[e.outcome] || e.outcome;
  const base = e.action ? (ACTIONS[e.action] || e.action) : "Answered you";
  const status = STATUS[e.status];
  if (!status) return base;
  // Stage 4: say when it went without the owner's ✅, and how sure it was.
  const sure = Number.isInteger(e.draft?.confidence) ? `, ${e.draft.confidence}% sure` : "";
  return `${base} (${e.autoApproved ? `by itself${sure}, ` : ""}${status})`;
}

/** Card 7: the latest decisions (kept 90 days). */
export default function RecentCard({ view, onRefresh, busy }) {
  const recent = view.recent || [];
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ marginTop: 0 }}>Latest decisions</h3>
        <button className="btn btn-ghost" disabled={busy} onClick={onRefresh}>Refresh</button>
      </div>
      {recent.length === 0 ? <div className="muted">None yet.</div> : (
        <table className="data-table">
          <thead><tr><th>When</th><th>Chat</th><th>Decision</th><th>Draft</th><th>Why</th><th>Cost</th></tr></thead>
          <tbody>
            {recent.map((e) => (
              <tr key={e.id}>
                <td>{new Date(e.createdAt).toLocaleString()}</td>
                <td>{e.chatTitle || (e.source === "system" ? "system" : "")}</td>
                <td>{what(e)}</td>
                <td>{(e.draft?.messages || []).map((m, i) => <div key={i}>{m}</div>)}</td>
                <td>{e.reason}</td>
                <td>{e.costUsd ? `$${e.costUsd.toFixed(3)}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
