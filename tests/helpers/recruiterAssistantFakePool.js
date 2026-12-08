'use strict';

/**
 * An in-memory stand-in for `database/pool.js`, just enough for the Recruiter
 * Assistant stores (database/recruiterAssistant/*): the settings row, the
 * events and the cursors. It reads the SET list of an UPDATE the way Postgres
 * would ($n, NULL, NOW(), 'text'), so the stores' real SQL is exercised
 * without a database. Learning (migration 0120) keeps lessons and examples. The CHECKs that matter are enforced like the table's.
 * tests/recruiterAssistantStorePg.test.js runs the same stores on Postgres.
 */

function defaultRow() {
  const day = { from: '06:00', to: '21:00' };
  return {
    id: 1, mode: 'off', paused: false, timezone: 'America/Chicago',
    schedule: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, day])),
    model: 'claude-sonnet-5-5', daily_budget_usd: '5.00', scan_interval_minutes: 30, scan_chat_ids: [],
    watch_folder_id: null, scan_folder_id: null, telegram_info: null, telegram_info_at: null, watch_chat_ids: [], rules_text: '', max_cpm: 85, min_experience_years: '2.0',
    max_driver_age: 60, max_percent_pay: 30, max_fee_usd: 0, hourly_send_cap: 20, approval_minutes: 120, auto_min_confidence: 85, cascade_trial: false, hiring_chat_id: null, hiring_tag_text: '', contacts: [],
    owner_telegram_id: null, owner_verified_at: null, notify_drafts: true,
    tg_api_id_encrypted: null, tg_api_hash_encrypted: null, tg_session_encrypted: null,
    anthropic_key_encrypted: null, anthropic_key_last4: null, credentials_fingerprint: null,
    credentials_updated_at: null, updated_at: new Date(), updated_by: null,
  };
}

function splitTopLevel(text) {
  const out = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
    } else current += ch;
  }
  if (current.trim()) out.push(current);
  return out;
}

function valueOf(expr, values, row = {}) {
  const e = expr.trim();
  const coalesce = /^COALESCE\((\w+),\s*(.+)\)$/i.exec(e);
  if (coalesce) return row[coalesce[1]] ?? valueOf(coalesce[2], values, row);
  const param = /^\$(\d+)(?:::[a-z\[\]]+)?$/i.exec(e);
  if (param) return values[Number(param[1]) - 1];
  if (/^NULL$/i.test(e)) return null;
  if (/^NOW\(\)$/i.test(e)) return new Date();
  const quoted = /^'(.*)'$/.exec(e);
  if (quoted) return quoted[1];
  throw new Error(`fake pool: cannot read "${e}"`);
}

function checkRow(row) {
  if (row.mode !== 'off') {
    const owner = row.owner_telegram_id && row.owner_verified_at;
    const creds = row.tg_api_id_encrypted && row.tg_api_hash_encrypted && row.tg_session_encrypted && row.anthropic_key_encrypted;
    if (!owner || !creds) throw Object.assign(new Error('violates check constraint'), { code: '23514' });
  }
}

function createFakePool() {
  const db = { row: defaultRow(), events: [], cursors: {}, statements: [] };
  let nextId = 1;
  async function query(text, values = []) {
    db.statements.push({ text, values });
    if (/SELECT \* FROM recruiter_assistant_settings/.test(text)) return { rows: db.row ? [db.row] : [] };
    const update = /UPDATE recruiter_assistant_settings\s+SET([\s\S]+?)WHERE id = 1(?: AND owner_telegram_id = \$(\d+)::bigint)?/.exec(text);
    if (update) {
      if (update[2] && String(db.row.owner_telegram_id) !== String(values[Number(update[2]) - 1])) return { rows: [] };
      const next = { ...db.row };
      for (const part of splitTopLevel(update[1])) {
        const [col, ...rest] = part.split('=');
        const value = valueOf(rest.join('='), values, db.row);
        // jsonb comes back from Postgres as an object, not the text that was sent.
        const jsonb = ['schedule', 'telegram_info', 'contacts'].includes(col.trim());
        next[col.trim()] = jsonb && typeof value === 'string' ? JSON.parse(value) : value;
      }
      checkRow(next);
      db.row = next;
      return { rows: [db.row] };
    }
    if (/INSERT INTO recruiter_assistant_events/.test(text)) {
      if (db.events.some((e) => e.event_key === values[0])) return { rows: [] };
      const row = {
        id: nextId++, event_key: values[0], created_at: new Date(), mode: values[1], source: values[2], chat_id: values[3],
        chat_title: values[4], message_ids: values[5], outcome: values[6], action: values[7],
        draft: values[8] ? JSON.parse(values[8]) : null, reason: values[9], model: values[10], cost_usd: values[15],
        owner_notified_at: null,
      };
      db.events.push(row);
      return { rows: [row] };
    }
    if (/UPDATE recruiter_assistant_events SET owner_notified_at/.test(text)) {
      const e = db.events.find((x) => String(x.id) === String(values[0]));
      if (e) e.owner_notified_at = new Date();
      return { rows: [] };
    }
    if (/SUM\(cost_usd\)/.test(text)) {
      return { rows: [{ spent: db.events.reduce((sum, e) => sum + Number(e.cost_usd || 0), 0) }] };
    }
    if (/SELECT \* FROM recruiter_assistant_events/.test(text)) return { rows: [...db.events].reverse() };
    if (/SELECT chat_id, last_message_id FROM recruiter_assistant_cursors/.test(text)) {
      return { rows: Object.entries(db.cursors).map(([chat_id, last_message_id]) => ({ chat_id, last_message_id })) };
    }
    if (/INSERT INTO recruiter_assistant_cursors/.test(text)) {
      const [chat, id] = values;
      db.cursors[chat] = String(Math.max(Number(db.cursors[chat] || 0), Number(id)));
      return { rows: [{ last_message_id: db.cursors[chat] }] };
    }
    const learned = learningQuery(db, text, values);
    if (learned) return learned;
    throw new Error(`fake pool: unexpected SQL ${text.slice(0, 60)}`);
  }
  return { db, pool: {}, query };
}

/** Learning (migration 0120): lessons, examples, and what the assistant sent. */
function learningQuery(db, text, values) {
  db.lessons ||= [];
  db.examples ||= [];
  if (/INSERT INTO recruiter_assistant_lessons/.test(text)) {
    const row = { id: db.lessons.length + 1, created_at: new Date(), source: values[0], text: values[1], context: values[2], active: true };
    db.lessons.push(row);
    return { rows: [row] };
  }
  if (/FROM recruiter_assistant_lessons WHERE active/.test(text)) return { rows: db.lessons.filter((l) => l.active) };
  if (/UPDATE recruiter_assistant_lessons SET active = FALSE/.test(text)) {
    const l = db.lessons.find((x) => String(x.id) === String(values[0]) && x.active);
    if (l) l.active = false;
    return { rows: [], rowCount: l ? 1 : 0 };
  }
  if (/INSERT INTO recruiter_assistant_examples/.test(text)) {
    if (db.examples.some((e) => e.chat_id === values[0] && e.owner_message_id === values[1])) return { rows: [], rowCount: 0 };
    db.examples.push({
      chat_id: values[0], owner_message_id: values[1], said_at: values[2], recruiter_text: values[3], owner_reply: values[4], created_at: new Date(),
    });
    return { rows: [], rowCount: 1 };
  }
  if (/COUNT\(\*\)::int AS n/.test(text)) {
    const newest = db.examples.map((e) => e.said_at).sort().pop() || null;
    return { rows: [{ n: db.examples.length, last_added: null, newest }] };
  }
  if (/FROM recruiter_assistant_examples ORDER BY said_at DESC/.test(text)) {
    return { rows: [...db.examples].sort((a, b) => String(b.said_at).localeCompare(String(a.said_at))) };
  }
  if (/UPDATE recruiter_assistant_events SET sent_message_ids/.test(text)) {
    const e = db.events.find((x) => String(x.id) === String(values[0]));
    if (e) e.sent_message_ids = JSON.parse(values[1]);
    return { rows: [], rowCount: e ? 1 : 0 };
  }
  if (/SELECT chat_id, sent_message_ids FROM recruiter_assistant_events/.test(text)) {
    return { rows: db.events.filter((e) => e.sent_message_ids).map((e) => ({ chat_id: e.chat_id, sent_message_ids: e.sent_message_ids })) };
  }
  return null;
}

module.exports = { createFakePool, defaultRow };
