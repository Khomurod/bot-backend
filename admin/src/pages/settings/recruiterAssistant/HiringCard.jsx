import React, { useEffect, useState } from "react";

/**
 * Card: where the owner's HIRING command posts (migration 0123). Start with a
 * test group, then switch to the real HIRING group. The tag is the reply under
 * every post (who checks the driver). A command in the chat ("take the CDL
 * from the chat with Ali and post it to hiring") shows a preview in the Wenze
 * bot, and nothing is posted before ✅ there.
 */
export default function HiringCard({ settings, busy, save }) {
  const [chatId, setChatId] = useState(settings.hiringChatId || "");
  const [tag, setTag] = useState(settings.hiringTagText || "");
  useEffect(() => { setChatId(settings.hiringChatId || ""); setTag(settings.hiringTagText || ""); },
    [settings.hiringChatId, settings.hiringTagText]);
  const ok = chatId === "" || /^-?[1-9]\d{0,18}$/.test(chatId.trim());

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>HIRING posts by command</h3>
      <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 0 }}>
        Write in the chat above or to the Wenze bot, for example &quot;take the CDL from the chat with Ali and post
        it to hiring&quot;. The assistant finds the driver&apos;s documents, builds your caption, and shows you a
        preview with the pictures in the Wenze bot. Nothing is posted before you press ✅ there. Use a test group
        first.
      </p>
      <div className="form-group">
        <label htmlFor="ra-hiring">Post to this chat (Telegram id)</label>
        <input id="ra-hiring" className="form-input" style={{ maxWidth: 240 }} placeholder="-1001234567890"
          value={chatId} disabled={busy} onChange={(e) => setChatId(e.target.value.replace(/[^\d-]/g, ""))} />
      </div>
      <div className="form-group">
        <label htmlFor="ra-hiring-tag">Reply under every post</label>
        <input id="ra-hiring-tag" className="form-input" maxLength={300} value={tag} disabled={busy}
          placeholder="please check his mvr and psp @..." onChange={(e) => setTag(e.target.value)} />
      </div>
      <button className="btn btn-primary" disabled={busy || !ok}
        onClick={() => save({ hiringChatId: chatId.trim() || null, hiringTagText: tag.trim() }, "Saved.")}>
        Save
      </button>
    </div>
  );
}
