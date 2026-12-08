import React, { useEffect, useState } from "react";

const MAX_CHARS = 40000;

/** Card 5: the owner's rules in their own words, and the hard limits the code enforces. */
export default function RulesCard({ settings, busy, save }) {
  const [rules, setRules] = useState(settings.rulesText || "");
  const [maxCpm, setMaxCpm] = useState(String(settings.maxCpm));
  const [minYears, setMinYears] = useState(String(settings.minExperienceYears));
  const [maxAge, setMaxAge] = useState(String(settings.maxDriverAge));
  useEffect(() => {
    setRules(settings.rulesText || "");
    setMaxCpm(String(settings.maxCpm));
    setMinYears(String(settings.minExperienceYears));
    setMaxAge(String(settings.maxDriverAge));
  }, [settings.rulesText, settings.maxCpm, settings.minExperienceYears, settings.maxDriverAge]);

  const numbersOk = /^\d{2,3}$/.test(maxCpm) && /^\d{1,2}(\.\d)?$/.test(minYears) && /^\d{2}$/.test(maxAge);
  const changed = rules !== (settings.rulesText || "")
    || maxCpm !== String(settings.maxCpm)
    || minYears !== String(settings.minExperienceYears)
    || maxAge !== String(settings.maxDriverAge);

  const submit = () => save({
    rulesText: rules,
    maxCpm: Number(maxCpm),
    minExperienceYears: Number(minYears),
    maxDriverAge: Number(maxAge),
  }, "Saved. The assistant uses the new rules within a minute.");

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>5. Your rules and style</h3>
      <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 0 }}>
        Write it the way you would explain it to a new assistant: who you hire, what you never accept, how you write
        to recruiters (with real examples of your messages), what you answer in each situation, your company block,
        and the format of a HIRING post. Claude follows this text. It is kept only in Wenze&apos;s database.
      </p>
      <div className="form-group">
        <label htmlFor="ra-rules">Rules ({rules.length} of {MAX_CHARS} characters)</label>
        <textarea id="ra-rules" className="form-input" rows={14} value={rules} disabled={busy}
          maxLength={MAX_CHARS} onChange={(e) => setRules(e.target.value)} />
      </div>
      <div style={{ fontSize: 13, marginBottom: 8 }}>
        Hard limits, checked by the program whatever the text says:
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        <div className="form-group">
          <label htmlFor="ra-cpm">Highest CPM</label>
          <input id="ra-cpm" className="form-input" style={{ maxWidth: 100 }} inputMode="numeric" value={maxCpm}
            disabled={busy} onChange={(e) => setMaxCpm(e.target.value.replace(/[^\d]/g, ""))} />
        </div>
        <div className="form-group">
          <label htmlFor="ra-years">Minimum years of experience</label>
          <input id="ra-years" className="form-input" style={{ maxWidth: 100 }} inputMode="decimal" value={minYears}
            disabled={busy} onChange={(e) => setMinYears(e.target.value.replace(/[^\d.]/g, ""))} />
        </div>
        <div className="form-group">
          <label htmlFor="ra-age">Oldest driver age</label>
          <input id="ra-age" className="form-input" style={{ maxWidth: 100 }} inputMode="numeric" value={maxAge}
            disabled={busy} onChange={(e) => setMaxAge(e.target.value.replace(/[^\d]/g, ""))} />
        </div>
      </div>
      <button className="btn btn-primary" disabled={busy || !numbersOk || !changed} onClick={submit}>Save</button>
    </div>
  );
}
