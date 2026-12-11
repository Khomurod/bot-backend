import React, { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../../../api";

const POLL_MS = 3000;

function describe(proposal) {
  if (!proposal) return null;
  const lines = Object.entries(proposal.settings || {}).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`);
  // Several at once (11 December 2026): the lists, and an older proposal's single items.
  const adds = [...(proposal.rulesAdds || []), ...(proposal.rulesAppend ? [proposal.rulesAppend] : [])];
  const edits = [...(proposal.rulesReplaces || []), ...(proposal.rulesReplace ? [proposal.rulesReplace] : [])];
  for (const add of adds) lines.push(`new standing order: ${add}`);
  for (const r of edits) lines.push(`in the rules: "${r.old}" becomes "${r.new}"`);
  if (lines.length > 1) lines.push(`One ✅ applies all ${lines.length}; ✖ changes nothing.`);
  return lines;
}

const STATUS = { applied: "✅ Applied", rejected: "✖ Not applied", expired: "⌛ Too old" };

/**
 * Talk to the assistant in plain words (migration 0118), like a chat. A change
 * it proposes shows ✅ Apply / ✖ Cancel and is applied only on ✅. The same
 * conversation is open in the Wenze bot's private chat. A message with /learn
 * at its start or end is a lesson (migration 0120): the answer carries the
 * page's view, so the lessons card shows it at once.
 */
export default function ChatCard({ onApplied }) {
  const [messages, setMessages] = useState([]);
  const [running, setRunning] = useState(false);
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState([]);
  const picker = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const bottom = useRef(null);

  const load = useCallback(async () => {
    try {
      const out = await api.getRecruiterAssistantChat();
      setMessages(out.messages || []);
      setRunning(Boolean(out.running));
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const waiting = messages.some((m) => m.role === "owner" && (m.status === "pending" || m.status === "working"));
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: "nearest" }); }, [messages.length]);

  const send = async () => {
    const t = text.trim();
    if (!t && !photos.length) return;
    setBusy(true); setError(null);
    try {
      // Photos to post a driver to HIRING (11 December 2026): kept in the server's memory only.
      const out = photos.length ? await api.sendRecruiterAssistantPhotos(t, photos) : await api.sendRecruiterAssistantChat(t);
      setPhotos([]);
      if (picker.current) picker.current.value = "";
      setMessages(out.messages || []);
      setRunning(Boolean(out.running));
      setText("");
      if (out.view && onApplied) onApplied(out.view);
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  const choose = async (id, n) => {
    setBusy(true); setError(null);
    try {
      const out = await api.chooseRecruiterAssistantChoice(id, n);
      setMessages(out.messages || []);
      if (!out.ok && out.text) setError(out.text);
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  const decide = async (id, approve) => {
    setBusy(true); setError(null);
    try {
      const out = await api.decideRecruiterAssistantProposal(id, approve);
      setMessages(out.messages || []);
      if (!out.ok && out.text) setError(out.text);
      if (out.ok && approve && out.view && onApplied) onApplied(out.view);
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>Talk to the assistant</h3>
      <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 0 }}>
        Ask what is new, or tell it what to change in your own words: &quot;pause until 6 am&quot;, &quot;raise the
        limit to $25&quot;, &quot;do not call Lisa bro&quot;. A change is applied only when you press ✅. To teach it,
        put <code>/learn</code> at the start or the end of your message. You can write the same way to the Wenze
        bot. To post a driver to HIRING from photos you have elsewhere (email, Facebook), attach the CDL and
        medical card photos and write who it is from: &quot;send to hiring, from April&quot;. You see a preview with
        ✅ in the Wenze bot first.{running ? "" : " The assistant is not running now, so it cannot answer (/learn still works)."}
      </p>
      <div style={{ maxHeight: 360, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 8, padding: 8 }}>
        {messages.length === 0 && <div className="muted">No messages yet.</div>}
        {messages.map((m) => (
          <div key={m.id} style={{ textAlign: m.role === "owner" ? "right" : "left", margin: "6px 0" }}>
            <div style={{
              display: "inline-block", maxWidth: "80%", whiteSpace: "pre-wrap", padding: "6px 10px", borderRadius: 8,
              background: m.role === "owner" ? "var(--accent-soft, #e8f0fe)" : "var(--surface-2, #f4f4f5)",
            }}>
              {m.text}
              {m.proposal && (
                <div style={{ marginTop: 6, fontSize: 13 }}>
                  {describe(m.proposal).map((line) => <div key={line}>• {line}</div>)}
                  {m.proposalStatus === "proposed" ? (
                    <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                      <button className="btn btn-primary" disabled={busy} onClick={() => decide(m.id, true)}>✅ Apply</button>
                      <button className="btn btn-ghost" disabled={busy} onClick={() => decide(m.id, false)}>✖ Cancel</button>
                    </div>
                  ) : <div style={{ marginTop: 4 }}>{STATUS[m.proposalStatus] || ""}</div>}
                </div>
              )}
              {m.choices && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                  {m.choices.map((c, n) => (
                    <button key={c.label} className={m.chosen === n ? "btn btn-primary" : "btn btn-ghost"}
                      disabled={busy || m.chosen !== null} onClick={() => choose(m.id, n)}>{c.label}</button>
                  ))}
                </div>
              )}
              {m.role === "owner" && (m.status === "pending" || m.status === "working") && (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>thinking…</div>
              )}
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      {error && <div className="alert alert-error" style={{ marginTop: 8 }}>{error}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <textarea aria-label="Message to the assistant" className="form-input" rows={2} value={text} disabled={busy}
          placeholder="Write to the assistant…" onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button className="btn btn-primary" disabled={busy || (!text.trim() && !photos.length)} onClick={send}>Send</button>
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6, fontSize: 13 }}>
        <label className="btn btn-ghost" style={{ cursor: busy ? "default" : "pointer" }}>
          Attach photos
          <input ref={picker} aria-label="Photos for HIRING" type="file" accept="image/jpeg,image/png" multiple hidden
            disabled={busy} onChange={(e) => setPhotos(Array.from(e.target.files || []).slice(0, 6))} />
        </label>
        <span className="muted">{photos.length ? `${photos.length} photo(s): ${photos.map((f) => f.name).join(", ")}` : "JPG or PNG, up to 6"}</span>
      </div>
    </div>
  );
}
