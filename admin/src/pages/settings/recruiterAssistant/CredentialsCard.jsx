import React, { useState } from "react";

const EMPTY = { telegramApiId: "", telegramApiHash: "", telegramSession: "", anthropicKey: "" };

function state(isSet, extra) {
  if (!isSet) return "not set";
  return extra ? `set (…${extra})` : "set";
}

/**
 * Card 3: the Telegram login and the Anthropic key. Write-only: what is typed
 * here is sent once and never shown again; an empty field keeps what is saved.
 */
export default function CredentialsCard({ settings, busy, onSave, onClear }) {
  const [form, setForm] = useState(EMPTY);
  const c = settings.credentials || {};
  const typed = Object.values(form).some((v) => v.trim());
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const submit = async () => {
    const saved = await onSave(form, "Saved. The values are stored encrypted and will not be shown again.");
    if (saved) setForm(EMPTY);
  };

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>3. Telegram login and Claude key</h3>
      {!c.canStore && (
        <div className="alert alert-error">
          This server has no INTEGRATION_SECRET_KEY, so nothing secret can be stored here.
        </div>
      )}
      {c.unreadable && (
        <div className="alert alert-error">
          The saved credentials were stored under another server key and cannot be used. Enter all four again.
        </div>
      )}
      <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 0 }}>
        Make the Telegram login ONCE on your own computer with <code>recruiter-assistant/login.py</code> (it asks
        for the code Telegram sends you). It appears in Telegram as a new device, &quot;Wenze Recruiter
        Assistant&quot;. Never use the same login anywhere else. For Claude, create a separate key in the Anthropic
        Console, so its spending shows on its own line, and set a monthly limit there.
      </p>
      <div className="form-group">
        <label htmlFor="ra-api-id">Telegram API ID ({state(c.telegramApiId)})</label>
        <input id="ra-api-id" className="form-input" autoComplete="off" value={form.telegramApiId}
          disabled={busy} onChange={set("telegramApiId")} />
      </div>
      <div className="form-group">
        <label htmlFor="ra-api-hash">Telegram API hash ({state(c.telegramApiHash)})</label>
        <input id="ra-api-hash" type="password" className="form-input" autoComplete="off" value={form.telegramApiHash}
          disabled={busy} onChange={set("telegramApiHash")} />
      </div>
      <div className="form-group">
        <label htmlFor="ra-session">Telegram session ({state(c.telegramSession)})</label>
        <input id="ra-session" type="password" className="form-input" autoComplete="off" value={form.telegramSession}
          disabled={busy} onChange={set("telegramSession")} />
      </div>
      <div className="form-group">
        <label htmlFor="ra-anthropic">Anthropic API key ({state(c.anthropicKey, c.anthropicKeyLast4)})</label>
        <input id="ra-anthropic" type="password" className="form-input" autoComplete="off" value={form.anthropicKey}
          disabled={busy} onChange={set("anthropicKey")} />
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button className="btn btn-primary" disabled={busy || !typed || !c.canStore} onClick={submit}>
          Save
        </button>
        <button className="btn btn-ghost" disabled={busy || !(c.telegramSession || c.anthropicKey || c.telegramApiId)}
          onClick={() => { if (window.confirm("Remove all four values and switch the assistant off?")) onClear(); }}>
          Remove all
        </button>
      </div>
    </div>
  );
}
