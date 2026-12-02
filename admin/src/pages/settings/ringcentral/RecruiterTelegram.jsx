import React, { useEffect, useState } from "react";
import * as api from "../../../api";

/**
 * The recruiter's Telegram, for the leads bot's private chat (owner,
 * 2 December 2026): the person opens the leads bot and presses Start, and is
 * then picked here. From then on the leads and texts on THIS number also come
 * to them privately, and they can answer there; the group still gets
 * everything.
 *
 * Only people who pressed Start are offered: a bot cannot open a private chat
 * by itself, so a typed id would look linked and receive nothing. Someone
 * already linked to another recruiter is shown but cannot be chosen.
 */
export function startLabel(start, recruiterId) {
  const who = start.name || "No name";
  const handle = start.username ? ` (@${start.username})` : "";
  const elsewhere = start.recruiterId && start.recruiterId !== recruiterId
    ? ` · linked to ${start.recruiterName || `recruiter #${start.recruiterId}`}`
    : "";
  return `${who}${handle} · ID ${start.telegramUserId}${elsewhere}`;
}

export default function RecruiterTelegram({ recruiter, starts, onSaved, onMessage }) {
  const current = recruiter.telegramUserId || "";
  const [choice, setChoice] = useState(current);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setChoice(current); }, [current]);

  const list = starts || [];
  const knownCurrent = !current || list.some((s) => s.telegramUserId === current);

  const save = async () => {
    setBusy(true);
    try {
      const res = await api.setRecruiterTelegram(recruiter.id, choice || null);
      if (!choice) onMessage({ type: "success", text: `${recruiter.name}: Telegram unlinked.` });
      else if (res.notified) onMessage({ type: "success", text: `${recruiter.name}: Telegram linked. The bot wrote to them.` });
      else {
        onMessage({
          type: "error",
          text: `${recruiter.name}: Telegram linked, but the bot could not write to them. Ask them to open the leads bot and press Start again.`,
        });
      }
      await onSaved();
    } catch (err) {
      onMessage({ type: "error", text: err.message });
    } finally { setBusy(false); }
  };

  return (
    <div style={{ marginBottom: 12, padding: 10, borderRadius: 8, background: "var(--neutral-soft)" }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 6 }}>
        Telegram: leads privately from the leads bot
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-start" }}>
        <select
          className="form-input"
          style={{ maxWidth: 360 }}
          aria-label={`Telegram for ${recruiter.name}`}
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="">Not linked</option>
          {!knownCurrent && <option value={current}>ID {current}</option>}
          {list.map((s) => (
            <option
              key={s.telegramUserId}
              value={s.telegramUserId}
              disabled={Boolean(s.recruiterId && s.recruiterId !== recruiter.id)}
            >
              {startLabel(s, recruiter.id)}
            </option>
          ))}
        </select>
        <button className="btn btn-ghost btn-sm" onClick={save} disabled={busy || choice === current}>
          {busy ? "Saving…" : "Save Telegram"}
        </button>
      </div>
      <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4, maxWidth: 520 }}>
        Not in the list? Ask them to open the leads bot in Telegram and press Start, then reload this page.
        Once linked, new leads and texts on this number also come to them privately, and they can
        answer there. The group still gets everything.
      </div>
    </div>
  );
}
