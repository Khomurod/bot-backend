import React, { useEffect, useState } from "react";

const emptyRow = () => ({ name: "", chatId: "" });

/**
 * Card: the people and groups the assistant may also write to (migration
 * 0119), besides the chats of the two folders. Your standing orders name them
 * ("forward the driver's card to Dispatch John"); anyone not here is refused
 * by the program. You can also add one by telling the assistant in the chat.
 */
export default function ContactsCard({ settings, busy, save }) {
  const [rows, setRows] = useState(settings.contacts?.length ? settings.contacts : []);
  useEffect(() => { setRows(settings.contacts?.length ? settings.contacts : []); }, [settings.contacts]);

  const update = (i, patch) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const ok = rows.every((r) => r.name.trim() && /^-?[1-9]\d{0,18}$/.test(String(r.chatId).trim()));

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>Who else it may write to</h3>
      <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 0 }}>
        Besides the chats in your two folders. Your standing orders can name them, for example &quot;when Safety
        approves a driver, forward the driver&apos;s card to Dispatch John&quot;. Anybody not listed is refused.
      </p>
      {rows.length === 0 && <div className="muted" style={{ marginBottom: 8 }}>Nobody yet.</div>}
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
          <input aria-label={`Contact ${i + 1} name`} className="form-input" style={{ maxWidth: 220 }} placeholder="Name"
            value={r.name} disabled={busy} onChange={(e) => update(i, { name: e.target.value })} />
          <input aria-label={`Contact ${i + 1} Telegram id`} className="form-input" style={{ maxWidth: 200 }}
            placeholder="Telegram id" inputMode="numeric" value={r.chatId} disabled={busy}
            onChange={(e) => update(i, { chatId: e.target.value.replace(/[^\d-]/g, "") })} />
          <button className="btn btn-ghost" disabled={busy} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn btn-ghost" disabled={busy || rows.length >= 30} onClick={() => setRows([...rows, emptyRow()])}>
          Add a person or group
        </button>
        <button className="btn btn-primary" disabled={busy || !ok}
          onClick={() => save({ contacts: rows.map((r) => ({ name: r.name.trim(), chatId: String(r.chatId).trim() })) }, "Saved.")}>
          Save
        </button>
      </div>
    </div>
  );
}
