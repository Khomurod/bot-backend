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
  const extra = (event.draft && Array.isArray(event.draft.actions)) ? event.draft.actions : [];
  if (event.outcome !== 'decided' || !ACTION_WORDS[event.action]) return null;
  // A silent decision is told only when it does something elsewhere (stage C actions).
  if (event.action === 'silent' && !extra.length) return null;
  const asking = needsApproval(event);
  // A draft waiting for ✅ is always shown: nothing is sent without it.
  if (!notifyDrafts && event.action !== 'ask_owner' && !asking) return null;
  const draft = event.draft || {};
  let header = '🤖 Recruiter Assistant';
  if (event.mode === 'shadow') header = '🕶 Recruiter Assistant (shadow: nothing was sent)';
  else if (asking) header = '🤖 Recruiter Assistant: send this?';
  const lines = [header, `Chat: ${clip(event.chatTitle || 'unknown', 120)}`];
  if (draft.message_id) lines.push(`About post #${draft.message_id} (to its author, after forwarding the post)`);
  let verb = ACTION_WORDS[event.action];
  if (asking) verb = 'Will send';
  else if (event.action === 'silent') verb = 'Would do';
  lines.push(`${verb}:`);
  if (draft.messages && draft.messages.length) lines.push(bullets(draft.messages));
  for (const a of draft.actions || []) lines.push(actionLine(a));
  if (event.reason) lines.push(`Why: ${clip(event.reason, 600)}`);
  if (event.action === 'post_hiring' && event.mode === 'ask' && !extra.length) {
    lines.push('Nothing to post: the documents were not named. Please post it yourself.');
  }
  return clip(lines.join('\n'), MAX_TEXT);
}

/**
 * Stage 3 ("Ask me first"): a reply or an opening message waits for the
 * owner's ✅. Posting to HIRING is not built yet, so it never asks.
 */
function needsApproval(event) {
  if (!event || event.mode !== 'ask' || event.outcome !== 'decided' || !event.draft) return false;
  const reply = event.action === 'reply' && Array.isArray(event.draft.messages) && event.draft.messages.length > 0;
  // Stage C: other actions wait for ✅ too, unless the decision is a question to the owner.
  const extra = event.action !== 'ask_owner' && Array.isArray(event.draft.actions) && event.draft.actions.length > 0;
  return reply || extra;
}

/** One line per extra action, in plain words. */
function actionLine(a) {
  if (a.type === 'forward') return `→ forward ${a.message_ids.length} message(s) to ${clip(a.to, 64)}`;
  return `→ to ${clip(a.to, 64)}:
${bullets(a.messages)}`;
}

function approvalKeyboard(eventId) {
  return {
    inline_keyboard: [[
      { text: '✅ Send', callback_data: `rasd:${eventId}:y` },
      { text: '✖ Skip', callback_data: `rasd:${eventId}:n` },
    ]],
  };
}

const STATUS_LINES = {
  approved: '✅ Approved: sending…',
  rejected: '✖ Skipped: nothing was sent. To teach me what was wrong, reply to this message with /learn and your words.',
  expired: '⌛ Too late: nothing was sent.',
  sent: '✅ Sent.',
  failed: '⚠️ Not sent',
  stale: '↩️ Not sent: the chat moved on (you or the recruiter wrote since).',
};
const STATUS_MARK = '\n\n• Status: ';

/** The owner's notice after a press or a send: the draft stays, the buttons go, one line says what happened. */
function withStatus(text, status, error = null) {
  const base = String(text || '').split(STATUS_MARK)[0];
  let line = STATUS_LINES[status] || status;
  if (status === 'failed' && error) line += `: ${clip(error, 200)}`;
  return clip(`${base}${STATUS_MARK}${line}`, MAX_TEXT);
}

const MODE_WORDS = {
  off: 'Off',
  shadow: 'Shadow (reads and drafts, sends nothing)',
  ask: 'Ask me first (sends a draft only after your ✅)',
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

module.exports = {
  noticeFor, statusText, scheduleLine, needsApproval, approvalKeyboard, withStatus, MAX_TEXT,
};
