'use strict';

/**
 * Recruiter Assistant: a change the assistant proposes when the owner asks for
 * one in plain words (migration 0118). Pure.
 *
 * WHAT A PROPOSAL MAY CHANGE is a closed list: the settings below (each value
 * checked by settingsRules exactly as a save from the page is), a standing
 * order ADDED to the owner's rules text, or one exact piece of the rules text
 * replaced. Never the credentials, never the owner. A proposal is applied
 * only after the owner's ✅ on it — switching to mode 'auto' included.
 *
 * Several changes at once (11 December 2026: seven rules took seven messages):
 * one proposal may carry several settings, several standing orders and several
 * exact rules edits, applied together by one ✅ in one settings write. Each item
 * is checked on its own first, so a refusal names the item; one bad item and
 * nothing is proposed, so nothing changes.
 */

const rules = require('./settingsRules');

const CHAT_KEYS = Object.freeze([
  'mode', 'paused', 'timezone', 'schedule', 'model', 'dailyBudgetUsd', 'scanIntervalMinutes',
  'scanFolderId', 'watchFolderId', 'scanChatIds', 'watchChatIds', 'maxCpm', 'minExperienceYears',
  'maxDriverAge', 'maxPercentPay', 'maxFeeUsd', 'notifyDrafts', 'hourlySendCap', 'approvalMinutes',
  'contacts', 'autoMinConfidence', 'cascadeTrial',
]);
const MAX_RULES_ADD = 4000;
const MAX_ITEMS = 12;
const STANDING_HEADING = '## Standing orders from the owner';

function parseValue(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function snippet(text, n = 60) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** The standing orders a change adds: the list, and the older single field (the weekly digest). */
function addsOf(change) {
  const adds = [...list(change.rules_add), ...(change.rules_append ? [change.rules_append] : [])];
  return adds.map((a) => String(a || '').trim()).filter(Boolean);
}

/** The exact rules edits a change makes: the list, and the older single pair. */
function replacesOf(change) {
  const pairs = [...list(change.rules_replace)];
  if (change.rules_replace_old) pairs.push({ old: change.rules_replace_old, new: change.rules_replace_new });
  return pairs.map((r) => ({ old: String(r?.old || ''), new: String(r?.new || '') }));
}

/**
 * The worker's raw `change` → a proposal the hub can store and later apply,
 * or `{error}` in words that name the item refused. `{proposal: null}` when
 * nothing is to change.
 */
function normaliseProposal(change, currentRulesText = '') {
  if (!change || typeof change !== 'object' || change.kind !== 'change') return { proposal: null };
  const settings = list(change.settings);
  const adds = addsOf(change);
  const replaces = replacesOf(change);
  if (settings.length + adds.length + replaces.length > MAX_ITEMS) {
    return { error: `At most ${MAX_ITEMS} changes at once; nothing will change. Please split it.` };
  }
  const patch = {};
  for (const item of settings) {
    const key = String(item?.key || '');
    if (!CHAT_KEYS.includes(key)) return { error: `"${key.slice(0, 40)}" cannot be changed from the chat; nothing will change.` };
    const value = parseValue(item.value);
    const one = rules.validatePatch({ [key]: value });
    if (one.error) return { error: `the setting ${key}: ${one.error} Nothing will change.` };
    patch[key] = value;
  }
  const { values, error } = rules.validatePatch(patch);
  if (error) return { error };
  for (const add of adds) {
    if (add.length > MAX_RULES_ADD) return { error: `the standing order "${snippet(add)}" is too long; nothing will change.` };
  }
  // Each edit must find its text in the rules as the edits before it left them.
  let text = String(currentRulesText);
  for (const r of replaces) {
    if (!r.old || !text.includes(r.old)) {
      return { error: `the rules edit "${snippet(r.old)}": that text is not in the rules any more; nothing will change.` };
    }
    text = text.replace(r.old, r.new);
  }
  if (!Object.keys(values).length && !adds.length && !replaces.length) return { proposal: null };
  const summary = String(change.summary || '').trim().slice(0, 600) || 'Change the assistant\'s settings.';
  return {
    proposal: {
      summary,
      settings: values,
      rulesAdds: adds,
      rulesReplaces: replaces.map((r) => ({ old: r.old.slice(0, MAX_RULES_ADD), new: r.new.slice(0, MAX_RULES_ADD) })),
    },
  };
}

/** A stored proposal's rules items, older rows (one rulesAppend, one rulesReplace) included. */
function rulesItems(proposal) {
  const adds = [...list(proposal?.rulesAdds), ...(proposal?.rulesAppend ? [proposal.rulesAppend] : [])];
  const replaces = [...list(proposal?.rulesReplaces), ...(proposal?.rulesReplace?.old ? [proposal.rulesReplace] : [])];
  return { adds, replaces };
}

/** The rules text after a proposal, or null when the proposal does not touch it. */
function rulesAfter(rulesText, proposal, today = new Date()) {
  let text = String(rulesText || '');
  const { adds, replaces } = rulesItems(proposal);
  for (const r of replaces) {
    if (!text.includes(r.old)) return { error: `The text to replace ("${snippet(r.old)}") is not in the rules any more.` };
    text = text.replace(r.old, r.new || '');
  }
  if (adds.length) {
    const date = today.toISOString().slice(0, 10);
    if (!text.includes(STANDING_HEADING)) text = `${text.trimEnd()}\n\n${STANDING_HEADING}\n`;
    for (const add of adds) text = `${text.trimEnd()}\n- (${date}) ${add}`;
  }
  if (!adds.length && !replaces.length) return { text: null };
  if (text.length > rules.MAX_RULES_CHARS) return { error: 'The rules would become too long; remove something first.' };
  return { text };
}

/** Plain words for the owner: what ✅ will change, one line per item. */
function describeProposal(proposal) {
  if (!proposal) return '';
  const lines = [`Change: ${proposal.summary}`];
  for (const [key, value] of Object.entries(proposal.settings || {})) {
    lines.push(`• ${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`);
  }
  const { adds, replaces } = rulesItems(proposal);
  for (const add of adds) lines.push(`• new standing order: ${add}`);
  for (const r of replaces) lines.push(`• in the rules, "${r.old.slice(0, 200)}" becomes "${r.new.slice(0, 200)}"`);
  const n = lines.length - 1;
  if (n > 1) lines.push(`One ✅ applies all ${n}; ✖ changes nothing.`);
  return lines.join('\n');
}

module.exports = {
  CHAT_KEYS, STANDING_HEADING, MAX_ITEMS, normaliseProposal, rulesAfter, describeProposal,
};
