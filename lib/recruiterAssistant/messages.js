'use strict';

/**
 * Recruiter Assistant: what the owner reads in the Wenze bot's private chat.
 * Pure. Plain text (no parse mode), so nothing a recruiter wrote can turn into
 * markup. docs/architecture/recruiter-assistant.md → Owner control.
 */

const MAX_TEXT = 3500;
// Stage 4: how sure the model must be to send by itself, unless the owner chose otherwise.
const DEFAULT_SURE = 85;
const { TRUSTED_MIN, trustLine } = require('./trust');
const FIX_ACTIONS = ['edit_sent', 'delete_sent'];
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
 * not told about it (a silent decision, a filter summary). Every draft that
 * waits for ✅ or is sent by itself is told, whatever `notifyDrafts` says.
 */
function noticeFor(event, { notifyDrafts = true, autoMinConfidence = DEFAULT_SURE } = {}) {
  if (!event) return null;
  if (event.draft?.hiring) return hiringNotice(event);
  if (FIX_ACTIONS.includes(event.action)) return fixNotice(event);
  if (event.outcome === 'budget_reached' || event.outcome === 'error') {
    return clip(`⚠️ Recruiter Assistant\n${event.reason || 'Something needs your attention.'}`, MAX_TEXT);
  }
  const extra = (event.draft && Array.isArray(event.draft.actions)) ? event.draft.actions : [];
  if (event.outcome !== 'decided' || !ACTION_WORDS[event.action]) return null;
  // A silent decision is told only when it does something elsewhere (stage C actions).
  if (event.action === 'silent' && !extra.length) return null;
  const plan = sendPlan(event, autoMinConfidence);
  // A draft waiting for ✅, or sent by itself, is always shown.
  if (!notifyDrafts && event.action !== 'ask_owner' && plan === 'none') return null;
  const draft = event.draft || {};
  let header = '🤖 Recruiter Assistant';
  if (event.mode === 'shadow') header = '🕶 Recruiter Assistant (shadow: nothing was sent)';
  else if (plan === 'auto') header = '🤖 Recruiter Assistant: sending by itself';
  else if (plan === 'ask') header = '🤖 Recruiter Assistant: send this?';
  const lines = [header, `Chat: ${clip(event.chatTitle || 'unknown', 120)}`];
  if (draft.message_id) lines.push(`About post #${draft.message_id} (to its author, after forwarding the post)`);
  let verb = ACTION_WORDS[event.action];
  if (plan === 'auto') verb = 'Sending';
  else if (plan === 'ask') verb = 'Will send';
  else if (event.action === 'silent') verb = 'Would do';
  lines.push(`${verb}:`);
  if (draft.messages && draft.messages.length) lines.push(bullets(draft.messages));
  for (const a of draft.actions || []) lines.push(actionLine(a));
  if (event.reason) lines.push(`Why: ${clip(event.reason, 600)}`);
  const sure = Number.isInteger(draft.confidence) ? `${draft.confidence}%` : 'unknown';
  const held = Array.isArray(draft.held_by) && draft.held_by.length > 0;
  if (event.source === 'command' && draft.command) lines.push(`Your command: ${clip(draft.command, 300)}`);
  if (plan === 'auto') lines.push(`Sure: ${sure}. Pause it with /recruiter.`);
  else if (plan === 'ask' && held) {
    // A scan pick held for the owner: what the rules do not cover (decisions.py), or a recruiter
    // already written to this week about a driver who cannot be told apart by name (repeats.js).
    lines.push(`Your call first: ${clip(draft.held_by.join('; '), 300)}.`);
  } else if (plan === 'ask' && event.mode === 'auto' && event.source !== 'command') {
    lines.push(`Not sure enough to send by itself (sure: ${sure}, it needs ${neededFor(event, autoMinConfidence)}%).`);
  }
  if (event.action === 'post_hiring' && (event.mode === 'ask' || event.mode === 'auto') && !extra.length) {
    lines.push('Nothing to post: the documents were not named. Please post it yourself.');
  }
  return clip(lines.join('\n'), MAX_TEXT);
}

/**
 * Whether a decision would put anything in Telegram: a reply with messages
 * (in the chat, or an opening message to a post's author), or stage C actions
 * elsewhere, unless the decision is a question to the owner.
 */
function sendsSomething(event) {
  if (!event || event.outcome !== 'decided' || !event.draft) return false;
  const reply = event.action === 'reply' && Array.isArray(event.draft.messages) && event.draft.messages.length > 0;
  const extra = event.action !== 'ask_owner' && Array.isArray(event.draft.actions) && event.draft.actions.length > 0;
  return reply || extra;
}

/**
 * What happens to a decision (stage 3 and stage 4):
 * - 'ask': it waits for the owner's ✅ — in mode 'ask' always; in mode 'auto'
 *   when the model was less than `autoMinConfidence` percent sure, or said
 *   nothing about it;
 * - 'auto': mode 'auto' and sure enough, nothing held by the guards: it is
 *   sent without ✅ (an event sent that way stays 'auto' whatever the setting
 *   says later: `autoApproved`);
 * - 'none': nothing is sent (shadow, off, nothing to send).
 */
/**
 * The certainty a draft needs to go by itself: the owner's setting, or lower for
 * a simple reply the hub marked when it recorded it (`auto_min`, trust.js).
 */
function neededFor(event, autoMinConfidence = DEFAULT_SURE) {
  const owner = Number(autoMinConfidence || DEFAULT_SURE);
  const lower = event?.draft?.auto_min;
  return Number.isInteger(lower) && lower >= TRUSTED_MIN && lower < owner ? lower : owner;
}

function sendPlan(event, autoMinConfidence = DEFAULT_SURE) {
  // A HIRING post always waits for ✅ on its preview, never by itself: the owner's command (migration 0123)
  // or, since 11 December 2026, one prepared from a conversation where the recruiter sent the documents.
  if (event?.draft?.hiring) return event.mode === 'ask' || event.mode === 'auto' ? 'ask' : 'none';
  // Messages to a recruiter the owner told it to write (9 December 2026) wait for ✅ too.
  if (event?.source === 'command') {
    // 11 December 2026: an edit or a delete of a message the app sent waits for ✅ on its preview, always.
    const sends = event.draft?.hiring || (event.action === 'reply' && event.draft?.messages?.length)
      || (FIX_ACTIONS.includes(event.action) && event.draft?.sent_ids?.length);
    return sends && (event.mode === 'ask' || event.mode === 'auto') ? 'ask' : 'none';
  }
  if (event?.autoApproved) return 'auto';
  if (!sendsSomething(event)) return 'none';
  if (event.mode === 'ask') return 'ask';
  if (event.mode !== 'auto') return 'none';
  const confidence = event.draft.confidence;
  const sure = Number.isInteger(confidence) && confidence >= neededFor(event, autoMinConfidence);
  const held = Array.isArray(event.draft.held_by) && event.draft.held_by.length > 0;
  return sure && !held ? 'auto' : 'ask';
}

/** The decision waits for the owner's ✅ under its notice. */
function needsApproval(event, autoMinConfidence = DEFAULT_SURE) {
  return sendPlan(event, autoMinConfidence) === 'ask';
}

/**
 * The preview of the owner's HIRING command (migration 0123): exactly what will
 * be posted, where, from which messages, and the reply under it. Plain text, so
 * the caption's link shows as where it points.
 */
function hiringNotice(event) {
  const h = event.draft.hiring;
  const at = (title, username, id) => `${clip(title || 'unknown', 120)}${username ? ` (@${username})` : ''}, id ${id}`;
  const ids = (h.groups || []).flat();
  const r = h.recruiter || {};
  const link = r.username ? `https://t.me/${r.username}` : `the Telegram account of ${clip(r.name || r.id, 80)} (id ${r.id})`;
  // 11 December 2026: photos the owner gave it himself are numbered as he sent them, with what each shows.
  const pictures = h.upload
    ? `${h.upload.order.length} photo(s) you sent, in this order: ${h.upload.order.map((n, i) => `${n + 1} (${h.upload.kinds[i]})`).join(', ')}`
    : `${ids.length} photo(s)/file(s): ${ids.map((i) => `#${i}`).join(', ')}${(h.groups || []).length > 1 ? ' (photos and files go as 2 posts)' : ''}`;
  const lines = [
    '📤 Recruiter Assistant: post this to HIRING?',
    `To: ${at(h.toTitle, '', h.to)}`,
    `From: ${at(h.fromTitle, h.fromUsername, h.from_chat)}`,
    pictures,
    'Caption:',
    clip(String(h.captionText || '').replace(/3rd party's referral$/, `3rd party's referral → ${link}`), 900),
  ];
  if (h.tag) lines.push(`Then, as a reply under it: ${clip(h.tag, 520)}`);
  // 25 December 2026 (recruiter-assistant/safety_note.py): said here because this ✅ sends it too.
  lines.push('Then, to the recruiter in that chat: "checking with safety" (only where I answer, and not if you already said it)');
  // 11 December 2026: a limit is the owner's call on this preview, never a refusal.
  if (h.warnings?.length) lines.push(`⚠️ Check before ✅: ${h.warnings.map((w) => clip(w, 200)).join('; ')}`);
  if (event.draft.command) lines.push(`Your command: ${clip(event.draft.command, 300)}`);
  if (event.reason) lines.push(`Why: ${clip(event.reason, 300)}`);
  return clip(lines.join('\n'), MAX_TEXT);
}

/**
 * The preview of an edit or a delete of a message the app sent (11 December 2026): which message,
 * what it says now, and what it will say, or that it goes for everyone.
 */
function fixNotice(event) {
  const d = event.draft || {};
  const edit = event.action === 'edit_sent';
  const lines = [
    edit ? '✏️ Recruiter Assistant: edit this message?' : '🗑 Recruiter Assistant: delete for everyone?',
    `Chat: ${clip(event.chatTitle || 'unknown', 120)}`,
  ];
  (d.sent_ids || []).forEach((id, n) => lines.push(`#${id} now: ${clip((d.old || [])[n] || '(no text)', 300)}`));
  if (edit) lines.push(`New: ${clip((d.messages || [])[0], 500)}`);
  else lines.push('It will be deleted for everyone in the chat.');
  if (d.command) lines.push(`Your command: ${clip(d.command, 300)}`);
  return clip(lines.join('\n'), MAX_TEXT);
}

/** One line per extra action, in plain words. */
function actionLine(a) {
  if (a.type === 'forward') return `→ forward ${a.message_ids.length} message(s) to ${clip(a.to, 64)}`;
  if (a.type === 'add_docs') return `→ post ${a.message_ids.length} document(s) under the HIRING card #${a.card_id} (${clip(a.driver || 'the driver', 90)})`;
  if (a.type === 'add_phone') return `→ add the phone ${a.phone} to the HIRING card #${a.card_id} (${clip(a.driver || 'the driver', 90)})`;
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

const DONE_LINES = { edit_sent: '✅ Edited.', delete_sent: '✅ Deleted for everyone.' };

/** The owner's notice after a press or a send: the draft stays, the buttons go, one line says what happened. */
function withStatus(text, status, error = null, action = null) {
  const base = String(text || '').split(STATUS_MARK)[0];
  let line = (status === 'sent' && DONE_LINES[action]) || STATUS_LINES[status] || status;
  if (status === 'failed' && error) line += `: ${clip(error, 200)}`;
  // Posted to HIRING, but the recruiter could not be told (recruiter-assistant/safety_note.py).
  if (status === 'sent' && error) line += ` ${clip(error, 200)}`;
  return clip(`${base}${STATUS_MARK}${line}`, MAX_TEXT);
}

const MODE_WORDS = {
  off: 'Off',
  shadow: 'Shadow (reads and drafts, sends nothing)',
  ask: 'Ask me first (sends a draft only after your ✅)',
  auto: 'Automatic (sends by itself when sure, asks your ✅ otherwise)',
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
function statusText(settings, worker, spentTodayUsd, streaks = null) {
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
    ...(streaks && settings.mode === 'auto' ? [trustLine(streaks)] : []),
  ].join('\n');
}

module.exports = {
  noticeFor, statusText, scheduleLine, needsApproval, sendPlan, neededFor, approvalKeyboard, withStatus, MAX_TEXT,
};
