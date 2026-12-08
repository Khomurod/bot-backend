import React, { useEffect, useState } from "react";

const joinIds = (ids) => (ids || []).join("\n");
const splitIds = (text) => text.split(/[\s,;]+/).filter(Boolean);
const validIds = (ids) => ids.every((id) => /^-?[1-9]\d{0,18}$/.test(id));

function folderLabel(f) {
  const parts = [];
  if (f.groups) parts.push(`${f.groups} group${f.groups === 1 ? "" : "s"}`);
  if (f.people) parts.push(`${f.people} ${f.people === 1 ? "person" : "people"}`);
  return `${f.title}${parts.length ? ` (${parts.join(", ")})` : ""}`;
}

function FolderSelect({ id, label, hint, value, folders, busy, onChange }) {
  const known = folders.some((f) => String(f.id) === String(value));
  return (
    <div className="form-group">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="form-input" style={{ maxWidth: 420 }} value={value ?? ""} disabled={busy}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>
        <option value="">(none)</option>
        {!known && value ? <option value={value}>{`Folder ${value} (not in the list)`}</option> : null}
        {folders.map((f) => <option key={f.id} value={f.id}>{folderLabel(f)}</option>)}
      </select>
      <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>{hint}</div>
    </div>
  );
}

/**
 * Card 4: what it reads — the owner's Telegram folders (migration 0117). A chat
 * put in a folder in Telegram is read within minutes; nothing is typed here.
 * Chat ids stay possible under "More", for a chat that belongs in no folder.
 */
export default function SourcesCard({ view = {}, settings, busy, save, onRefreshFolders }) {
  const info = settings.telegramInfo || {};
  const folders = Array.isArray(info.folders) ? info.folders : [];
  const [scanFolder, setScanFolder] = useState(settings.scanFolderId ?? null);
  const [watchFolder, setWatchFolder] = useState(settings.watchFolderId ?? null);
  const [scan, setScan] = useState(joinIds(settings.scanChatIds));
  const [watch, setWatch] = useState(joinIds(settings.watchChatIds));
  const [scanEvery, setScanEvery] = useState(String(settings.scanIntervalMinutes || 30));
  const [more, setMore] = useState((settings.scanChatIds || []).length + (settings.watchChatIds || []).length > 0);
  useEffect(() => {
    setScanFolder(settings.scanFolderId ?? null);
    setWatchFolder(settings.watchFolderId ?? null);
    setScan(joinIds(settings.scanChatIds));
    setWatch(joinIds(settings.watchChatIds));
    setScanEvery(String(settings.scanIntervalMinutes || 30));
  }, [settings.scanFolderId, settings.watchFolderId, settings.scanChatIds, settings.watchChatIds, settings.scanIntervalMinutes]);

  const scanIds = splitIds(scan);
  const watchIds = splitIds(watch);
  const intervalOk = /^\d{1,3}$/.test(scanEvery) && Number(scanEvery) >= 5 && Number(scanEvery) <= 240;
  const ok = validIds(scanIds) && validIds(watchIds) && intervalOk;

  const submit = () => save({
    scanFolderId: scanFolder,
    watchFolderId: watchFolder,
    scanChatIds: scanIds,
    watchChatIds: watchIds,
    scanIntervalMinutes: Number(scanEvery),
  }, "Saved. Chats you add to these folders in Telegram are read within minutes.");

  let seen = "Your folders appear here once the Telegram login is saved.";
  if (info.me?.name) seen = `Logged in as ${info.me.name}${info.me.username ? ` (@${info.me.username})` : ""}.`;
  if (settings.telegramInfoAt) seen += ` Folders read ${new Date(settings.telegramInfoAt).toLocaleString()}.`;

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>4. What it reads: your Telegram folders</h3>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13, marginBottom: 8 }}>
        <span style={{ color: "var(--text-muted)" }}>{seen}</span>
        <button className="btn btn-ghost" disabled={busy || !settings.credentials?.telegramSession} onClick={onRefreshFolders}>
          Refresh the list
        </button>
      </div>
      <FolderSelect id="ra-scan-folder" label="Folder of recruiter groups to scan for driver offers" value={scanFolder}
        folders={folders} busy={busy} onChange={setScanFolder}
        hint="New driver offers in every group of this folder are checked on the timer. Add a new group to the folder in Telegram and it is scanned too." />
      <FolderSelect id="ra-watch-folder" label="Folder of recruiters you talk with" value={watchFolder}
        folders={folders} busy={busy} onChange={setWatchFolder}
        hint="Every chat in this folder is read the moment a message arrives. In a group, only messages that answer you or mention you." />
      <div style={{ fontSize: 13, marginBottom: 12 }}>
        Chats it opened itself (writing to the author of a driver offer): {view.openedCount ?? 0} in the last 30 days.
        They are read like this folder, without changing your Telegram folders.
      </div>
      <div className="form-group">
        <label htmlFor="ra-interval">Scan every (minutes)</label>
        <input id="ra-interval" className="form-input" style={{ maxWidth: 120 }} inputMode="numeric" value={scanEvery}
          disabled={busy} onChange={(e) => setScanEvery(e.target.value.replace(/[^\d]/g, ""))} />
      </div>
      <button className="btn btn-ghost" style={{ marginBottom: 8 }} onClick={() => setMore(!more)}>
        {more ? "Hide" : "More: single chats by ID"}
      </button>
      {more && (
        <>
          <div className="form-group">
            <label htmlFor="ra-scan">Extra groups to scan (chat IDs, one per line)</label>
            <textarea id="ra-scan" className="form-input" rows={2} value={scan} disabled={busy}
              onChange={(e) => setScan(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="ra-watch">Extra chats to read at once (chat IDs, one per line)</label>
            <textarea id="ra-watch" className="form-input" rows={2} value={watch} disabled={busy}
              onChange={(e) => setWatch(e.target.value)} />
          </div>
        </>
      )}
      <div>
        <button className="btn btn-primary" disabled={busy || !ok} onClick={submit}>Save</button>
        {!ok && <span style={{ fontSize: 12, color: "var(--text-muted)", marginLeft: 10 }}>Check the numbers.</span>}
      </div>
    </div>
  );
}
