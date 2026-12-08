import React, { useEffect, useState } from "react";

/** Card 2: the one person drafts go to and the only one obeyed in Telegram. */
export default function OwnerCard({ settings, busy, save, onTest }) {
  const [owner, setOwner] = useState(settings.ownerTelegramId || "");
  useEffect(() => { setOwner(settings.ownerTelegramId || ""); }, [settings.ownerTelegramId]);

  const typed = owner.trim();
  const valid = /^[1-9]\d{0,18}$/.test(typed);
  const unsaved = typed !== (settings.ownerTelegramId || "");
  const reached = Boolean(settings.ownerTelegramId && settings.ownerVerifiedAt);
  const me = settings.telegramInfo?.me;
  let note = me ? "Filled in from your Telegram login." : "Not saved yet.";
  if (reached) note = `Reached ${new Date(settings.ownerVerifiedAt).toLocaleString()}.`;
  else if (me && String(me.id) === String(settings.ownerTelegramId)) note = "Filled in from your Telegram login: send the test message.";
  else if (settings.ownerTelegramId) note = "Not reached yet: send the test message.";

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>2. Who it reports to</h3>
      <div className="form-group">
        <label htmlFor="ra-owner">Your Telegram user ID</label>
        <input id="ra-owner" className="form-input" inputMode="numeric" placeholder="e.g. 123456789"
          value={owner} disabled={busy} onChange={(e) => setOwner(e.target.value.replace(/[^\d]/g, ""))} />
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
          Drafts and questions go to this person in the Wenze bot, and only this person can pause it there.
          Open the Wenze bot and press <strong>Start</strong> first. Changing it switches the assistant off. {note}
        </div>
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button className="btn btn-primary" disabled={busy || !valid || !unsaved}
          onClick={() => save({ ownerTelegramId: typed }, "Saved. Now send the test message.")}>
          Save
        </button>
        <button className="btn btn-ghost" disabled={busy || !settings.ownerTelegramId || unsaved} onClick={onTest}>
          Send test message
        </button>
      </div>
    </div>
  );
}
