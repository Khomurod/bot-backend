import React from "react";

function day(value) {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString() : "";
}

/**
 * Card: what the assistant learned (migration 0120). The lessons you taught
 * with /learn, in your own words, each with Remove (the same as /forget N); and
 * how many of your own past answers to recruiters it learns your way of
 * answering from (read from your chats every day).
 */
export default function LessonsCard({ view, busy, onRemove }) {
  const lessons = view.learning?.lessons || [];
  const examples = view.learning?.examples || { count: 0 };

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>What it learned</h3>
      <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 0 }}>
        To teach it, put <code>/learn</code> at the start or the end of a message, in the chat above or to the Wenze
        bot. In the bot, send it as a reply to one of its drafts, so it knows which one you mean. It follows every
        lesson from the next message on; a newer lesson wins over an older one and over the rules below.
      </p>
      {lessons.length === 0 && <div className="muted" style={{ marginBottom: 8 }}>No lessons yet.</div>}
      {lessons.map((l) => (
        <div key={l.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBottom: 6 }}>
          <div style={{ flex: 1, whiteSpace: "pre-wrap" }}>
            <strong>#{l.id}</strong> <span className="muted">({day(l.createdAt)}{l.source === "bot" ? ", in the bot" : ""})</span>{" "}
            {l.text}
            {l.context && <div className="muted" style={{ fontSize: 12 }}>About a draft: {l.context.slice(0, 200)}</div>}
          </div>
          <button className="btn btn-ghost" disabled={busy} onClick={() => onRemove(l.id)}>Remove</button>
        </div>
      ))}
      <p style={{ fontSize: 13, marginBottom: 0 }}>
        {examples.count > 0
          ? `From your own chats: ${examples.count} answers you gave recruiters${examples.newest ? ` (newest ${day(examples.newest)})` : ""}. With every new message it is shown how you answered similar ones.`
          : "From your own chats: nothing yet. When it runs, it reads your answers to recruiters from the last 90 days in your chats folder, then the new ones every day."}
      </p>
    </div>
  );
}
