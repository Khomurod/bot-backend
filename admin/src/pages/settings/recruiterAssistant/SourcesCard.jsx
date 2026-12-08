import React, { useEffect, useState } from "react";

const joinIds = (ids) => (ids || []).join("\n");
const splitIds = (text) => text.split(/[\s,;]+/).filter(Boolean);
const validIds = (ids) => ids.every((id) => /^-?[1-9]\d{0,18}$/.test(id));

/** Card 4: what it reads — groups on the timer, a folder and chats at once. */
export default function SourcesCard({ settings, busy, save }) {
  const [scan, setScan] = useState(joinIds(settings.scanChatIds));
  const [folder, setFolder] = useState(settings.watchFolderId ? String(settings.watchFolderId) : "");
  const [watch, setWatch] = useState(joinIds(settings.watchChatIds));
  const [scanEvery, setScanEvery] = useState(String(settings.scanIntervalMinutes || 30));
  useEffect(() => {
    setScan(joinIds(settings.scanChatIds));
    setFolder(settings.watchFolderId ? String(settings.watchFolderId) : "");
    setWatch(joinIds(settings.watchChatIds));
    setScanEvery(String(settings.scanIntervalMinutes || 30));
  }, [settings.scanChatIds, settings.watchFolderId, settings.watchChatIds, settings.scanIntervalMinutes]);

  const scanIds = splitIds(scan);
  const watchIds = splitIds(watch);
  const folderOk = folder === "" || (/^\d{1,3}$/.test(folder) && Number(folder) >= 1 && Number(folder) <= 255);
  const intervalOk = /^\d{1,3}$/.test(scanEvery) && Number(scanEvery) >= 5 && Number(scanEvery) <= 240;
  const ok = validIds(scanIds) && validIds(watchIds) && folderOk && intervalOk;

  const submit = () => save({
    scanChatIds: scanIds,
    watchFolderId: folder === "" ? null : Number(folder),
    watchChatIds: watchIds,
    scanIntervalMinutes: Number(scanEvery),
  }, "Saved.");

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>4. What it reads</h3>
      <div className="form-group">
        <label htmlFor="ra-scan">Recruiter groups to scan (Telegram chat IDs, one per line)</label>
        <textarea id="ra-scan" className="form-input" rows={3} value={scan} disabled={busy}
          onChange={(e) => setScan(e.target.value)} />
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
          New driver offers in these groups are checked on the timer below. Posts that break a hard rule
          (lease, % pay, open SAP, Amazon, too little experience, too high CPM) are dropped before Claude reads them.
        </div>
      </div>
      <div className="form-group">
        <label htmlFor="ra-interval">Scan every (minutes)</label>
        <input id="ra-interval" className="form-input" style={{ maxWidth: 120 }} inputMode="numeric" value={scanEvery}
          disabled={busy} onChange={(e) => setScanEvery(e.target.value.replace(/[^\d]/g, ""))} />
      </div>
      <div className="form-group">
        <label htmlFor="ra-folder">Telegram folder number with your recruiter chats</label>
        <input id="ra-folder" className="form-input" style={{ maxWidth: 120 }} inputMode="numeric" value={folder}
          disabled={busy} onChange={(e) => setFolder(e.target.value.replace(/[^\d]/g, ""))} />
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
          Every chat you put in this folder is read the moment a message arrives. In a group, only messages that
          answer you or mention you are read. Leave empty for none.
        </div>
      </div>
      <div className="form-group">
        <label htmlFor="ra-watch">Other chats to read at once (chat IDs, one per line)</label>
        <textarea id="ra-watch" className="form-input" rows={2} value={watch} disabled={busy}
          onChange={(e) => setWatch(e.target.value)} />
      </div>
      <button className="btn btn-primary" disabled={busy || !ok} onClick={submit}>Save</button>
      {!ok && <span style={{ fontSize: 12, color: "var(--text-muted)", marginLeft: 10 }}>Check the numbers.</span>}
    </div>
  );
}
