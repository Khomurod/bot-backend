'use strict';

/**
 * Recruiter Assistant: what the worker reports about the owner's Telegram —
 * who is logged in and the folders, so the settings page can offer folders by
 * NAME (migration 0117). Pure. Everything is checked and clipped: it comes from
 * a child process and is shown in the admin. No message text, no credential.
 */

const MAX_FOLDERS = 40;

function int(value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function text(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
}

/** @returns {{me: object|null, folders: object[]}|null} null when the report is not usable at all */
function normaliseTelegramInfo(body) {
  if (!body || typeof body !== 'object') return null;
  const meId = String(body.me?.id ?? '');
  const me = /^[1-9]\d{0,18}$/.test(meId)
    ? { id: meId, name: text(body.me.name, 80) || null, username: text(body.me.username, 40) || null }
    : null;
  const folders = [];
  for (const f of Array.isArray(body.folders) ? body.folders.slice(0, MAX_FOLDERS) : []) {
    const id = int(f?.id, { min: 1, max: 255 });
    if (id === null) continue;
    folders.push({
      id,
      title: text(f.title, 64) || `Folder ${id}`,
      groups: int(f.groups) ?? 0,
      people: int(f.people) ?? 0,
    });
  }
  if (!me && !folders.length) return null;
  return { me, folders };
}

module.exports = { normaliseTelegramInfo, MAX_FOLDERS };
