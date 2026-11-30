import React, { useEffect, useMemo, useState } from "react";
import { unzipSync } from "fflate";
import * as api from "../../api";
import {
  baseName, isImageName, matchPhotos, mimeOf,
} from "./photoMatch";

/**
 * Birthdays → Employees → "Upload many photos" (owner, 30 November 2026):
 * the whole folder of staff photos at once instead of one by one.
 *
 * A ZIP (or any number of photos) is read IN THE BROWSER — nothing is sent
 * until "Save". Each photo is matched to an employee by its file name
 * (photoMatch.js: "NAMUNOV TESTBEK ULUG'BEK O'G'LI.png" is Testbek
 * Namunov); every match is shown and can be changed or skipped. Save
 * uploads them one at a time through the same upload as the single-photo
 * button, so each is checked and re-encoded on the server exactly the same
 * way. Employees who already have a photo keep it unless "Replace" is ticked.
 */

const MAX_MB = 10;
const STATUS = {
  matched: { cls: "badge-active", label: "Matched" },
  check: { cls: "badge-inactive", label: "Check" },
  ambiguous: { cls: "badge-inactive", label: "Choose" },
  none: { cls: "badge-inactive", label: "No match" },
  duplicate: { cls: "badge-inactive", label: "Same person twice" },
};

function titleCase(text) {
  return String(text || "").toLowerCase().replace(/(^|[\s-])(\S)/g, (_, sep, ch) => sep + ch.toUpperCase());
}

/** Every photo in what was chosen: the images inside a ZIP, and photos chosen as they are. */
export async function readChosen(fileList) {
  const out = [];
  for (const file of Array.from(fileList || [])) {
    if (/\.zip$/i.test(file.name)) {
      // eslint-disable-next-line no-await-in-loop
      const bytes = new Uint8Array(await file.arrayBuffer());
      const entries = unzipSync(bytes, { filter: (entry) => isImageName(entry.name) });
      for (const [path, data] of Object.entries(entries)) {
        const name = path.split("/").pop();
        out.push(new File([data], name, { type: mimeOf(name) }));
      }
    } else if (isImageName(file.name)) {
      out.push(file.type ? file : new File([file], file.name, { type: mimeOf(file.name) }));
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export default function BulkPhotoUpload({ employees, onDone, onClose }) {
  const [rows, setRows] = useState(null);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const byId = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const options = useMemo(() => [...employees].sort((a, b) => `${a.last_name} ${a.first_name}`.localeCompare(`${b.last_name} ${b.first_name}`)), [employees]);

  // The previews are object URLs: let them go with the rows.
  useEffect(() => () => { (rows || []).forEach((r) => URL.revokeObjectURL(r.url)); }, [rows]);

  const choose = async (e) => {
    setError(null);
    setResult(null);
    setBusy("Reading the photos…");
    try {
      const files = await readChosen(e.target.files);
      if (!files.length) throw new Error("No JPG, PNG or WEBP photo was found in what you chose.");
      const matches = matchPhotos(files, employees);
      setRows(files.map((file, i) => ({
        file, url: URL.createObjectURL(file), employeeId: matches[i].employeeId, status: matches[i].status,
      })));
    } catch (err) {
      setError(err.message || "The file could not be read.");
    } finally {
      setBusy(null);
      e.target.value = "";
    }
  };

  const setEmployee = (i, value) => setRows((all) => all.map((r, k) => (k === i
    ? { ...r, employeeId: value ? Number(value) : null, status: value ? "matched" : r.status }
    : r)));

  const toSave = (rows || []).filter((r) => r.employeeId != null
    && r.file.size <= MAX_MB * 1024 * 1024
    && (replace || !byId.get(r.employeeId)?.has_photo));

  const save = async () => {
    const saved = [];
    const failed = [];
    for (let i = 0; i < toSave.length; i += 1) {
      const row = toSave[i];
      setBusy(`Saving ${i + 1} of ${toSave.length}…`);
      try {
        // eslint-disable-next-line no-await-in-loop
        await api.uploadCompanyEmployeePhoto(row.employeeId, row.file);
        saved.push(row.file.name);
      } catch (err) {
        failed.push(`${row.file.name}: ${err.message}`);
      }
    }
    setBusy(null);
    setResult({ saved: saved.length, failed });
    setRows(null);
    await onDone();
  };

  const matched = (rows || []).filter((r) => r.employeeId != null).length;

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Upload many photos</h3>
        <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={Boolean(busy)}>Close</button>
      </div>
      <p style={{ color: "var(--text-secondary)" }}>
        Choose the ZIP with the photos (or select many photos at once). Each photo is matched to an employee by its
        file name, like &quot;NAMUNOV TESTBEK ULUG&apos;BEK O&apos;G&apos;LI.png&quot;. Check the list, change any
        match, then save. Nothing is saved before you press Save.
      </p>
      <label className="btn btn-secondary" style={{ cursor: busy ? "default" : "pointer" }}>
        Choose ZIP or photos
        <input type="file" accept=".zip,image/jpeg,image/png,image/webp" multiple hidden aria-label="Choose a ZIP or photos" onChange={choose} disabled={Boolean(busy)} />
      </label>
      {busy && <div className="loading" style={{ marginTop: 12 }}><div className="spinner"></div> {busy}</div>}
      {error && <div className="alert alert-error" style={{ marginTop: 12 }}>{error}</div>}
      {result && (
        <div className={`alert alert-${result.failed.length ? "error" : "success"}`} style={{ marginTop: 12 }}>
          {result.saved} photo(s) saved.
          {result.failed.length > 0 && <> {result.failed.length} not saved: {result.failed.join("; ")}</>}
        </div>
      )}

      {rows && !busy && (
        <>
          <div style={{ display: "flex", gap: 16, alignItems: "center", margin: "12px 0", flexWrap: "wrap" }}>
            <span style={{ fontSize: 13 }}>{rows.length} photo(s) · {matched} matched · {rows.length - matched} not matched</span>
            <label style={{ fontSize: 13 }}>
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace photos employees already have
            </label>
            <button className="btn btn-primary" onClick={save} disabled={!toSave.length}>Save {toSave.length} photo(s)</button>
          </div>
          <div className="table-container">
            <table>
              <thead><tr><th>Photo</th><th>File</th><th>Employee</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((r, i) => {
                  const employee = byId.get(r.employeeId);
                  const tooBig = r.file.size > MAX_MB * 1024 * 1024;
                  const kept = employee?.has_photo && !replace;
                  const badge = STATUS[r.status] || STATUS.none;
                  return (
                    <tr key={`${r.file.name}-${i}`}>
                      <td><img src={r.url} alt={r.file.name} style={{ width: 48, height: 48, objectFit: "cover", borderRadius: 6 }} /></td>
                      <td style={{ fontSize: 13 }}>{baseName(r.file.name)}</td>
                      <td>
                        <select className="form-input" aria-label={`Employee for ${r.file.name}`} value={r.employeeId ?? ""} onChange={(e) => setEmployee(i, e.target.value)}>
                          <option value="">— skip —</option>
                          {options.map((e) => (
                            <option key={e.id} value={e.id}>{titleCase(`${e.last_name} ${e.first_name}`.trim())}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <span className={`badge ${r.employeeId != null && r.status !== "check" ? STATUS.matched.cls : badge.cls}`}>
                          {r.employeeId == null ? badge.label : (r.status === "check" ? STATUS.check.label : STATUS.matched.label)}
                        </span>
                        {tooBig && <div style={{ fontSize: 12, color: "var(--danger)" }}>Larger than {MAX_MB} MB — skipped</div>}
                        {kept && <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Has a photo — kept</div>}
                        {r.status === "check" && r.employeeId != null && <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Matched by first name only — check</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
