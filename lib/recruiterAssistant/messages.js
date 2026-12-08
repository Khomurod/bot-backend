'use strict';

/**
 * Recruiter Assistant: what the owner reads in the Wenze bot's private chat.
 * Pure. Plain text (no parse mode), so nothing a recruiter wrote can turn into
 * markup. docs/architecture/recruiter-assistant.md → Owner control.
 */

const MAX_TEXT = 3500;
const ACTION_WORDS = {
  reply: 'Would reply',
  post_hiring: 'Would post to HIRING',
  ask_owner: 'Needs you',
  silent: 'Would stay silent',
};

function clip(text, max) {
  const s = String(text || '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function bullets(messages) {
  return (messages || []).map((m) => `• ${clip(m, 300)}`).join('\n');
}

/**
 * The private message for one recorded decision, or null when the owner is
 * not told about it (a silent decision, a filter summary).
 */
function noticeFor(event, { notifyDrafts = true } = {}) {
  if (!event) return null;
  if (event.outcome === 'budget_reached' || event.outcome === 'error') {
    return clip(`⚠️ Recruiter Assistant\n${event.reason || 'Something needs your attention.'}`, MAX_TEXT);
  }
  if (event.outcome !== 'decided' || !ACTION_WORDS[event.action] || event.action === 'silent') return null;
  if (!notifyDrafts && event.action !== 'ask_owner') return null;
  const draft = event.draft || {};
  const lines = [
    event.mode === 'shadow' ? '🕶 Recruiter Assistant (shadow: nothing was sent)' : '🤖 Recruiter Assistant',
    `Chat: ${clip(event.chatTitle || 'unknown', 120)}`,
  ];
  if (draft.message_id) lines.push(`About post #${draft.message_id} (to its author, after forwarding the post)`);
  lines.push(`${ACTION_WORDS[event.action]}:`);
  if (draft.messages && draft.messages.length) lines.push(bullets(draft.messages));
  if (event.reason) lines.push(`Why: ${clip(event.reason, 600)}`);
  return clip(lines.join('\n'), MAX_TEXT);
}

const MODE_WORDS = {
  off: 'Off',
  shadow: 'Shadow (reads and drafts, sends nothing)',
  ask: 'Ask me first',
  auto: 'Automatic',
};
const DAY_WORDS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

function scheduleLine(schedule) {
  if (!schedule) return 'not set';
  const parts = Object.keys(DAY_WORDS).map((d) => {
    const w = schedule[d];
    return `${DAY_WORDS[d]} ${w ? `${w.from}-${w.to}` : 'off'}`;
  });
  const first = parts[0].slice(4);
  return parts.every((p) => p.slice(4) === first) ? `every day ${first}` : parts.join(', ');
}

/** The `/recruiter` status card. */
function statusText(settings, worker, spentTodayUsd) {
  const w = worker || {};
  let workerLine = 'not running';
  if (w.running) workerLine = w.lastHeartbeatAt ? 'running' : 'starting';
  else if (w.restarting) workerLine = 'restarting';
  if (!w.running && w.blocked) workerLine += ` (${clip(w.blocked, 200)})`;
  return [
    '🤖 Recruiter Assistant',
    `Mode: ${MODE_WORDS[settings.mode] || settings.mode}${settings.paused ? ' (PAUSED)' : ''}`,
    `Hours: ${scheduleLine(settings.schedule)} (${settings.timezone})`,
    `Model: ${settings.model}`,
    `Spent today: $${Number(spentTodayUsd || 0).toFixed(2)} of $${Number(settings.dailyBudgetUsd).toFixed(2)}`,
    `Worker: ${workerLine}`,
  ].join('\n');
}

module.exports = { noticeFor, statusText, scheduleLine, MAX_TEXT };
