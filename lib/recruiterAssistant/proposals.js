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
 */

const rules = require('./settingsRules');

const CHAT_KEYS = Object.freeze([
  'mode', 'paused', 'timezone', 'schedule', 'model', 'dailyBudgetUsd', 'scanIntervalMinutes',
  'scanFolderId', 'watchFolderId', 'scanChatIds', 'watchChatIds', 'maxCpm', 'minExperienceYears',
  'maxDriverAge', 'maxPercentPay', 'maxFeeUsd', 'notifyDrafts', 'hourlySendCap', 'approvalMinutes',
  'contacts', 'autoMinConfidence', 'cascadeTrial',
]);
const MAX_RULES_ADD = 4000;
const STANDING_HEADING = '## Standing orders from the owner';

function parseValue(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * The worker's raw `change` → a proposal the hub can store and later apply,
 * or `{error}` in words. `{proposal: null}` when nothing is to change.
 */
function normaliseProposal(change, currentRulesText = '') {
  if (!change || typeof change !== 'object' || change.kind !== 'change') return { proposal: null };
  const patch = {};
  for (const item of Array.isArray(change.settings) ? change.settings : []) {
    const key = String(item?.key || '');
    if (!CHAT_KEYS.includes(key)) return { error: `"${key.slice(0, 40)}" cannot be changed from the chat.` };
    patch[key] = parseValue(item.value);
  }
  const { values, error } = rules.validatePatch(patch);
  if (error) return { error };
  const append = String(change.rules_append || '').trim();
  if (append.length > MAX_RULES_ADD) return { error: 'The new standing order is too long.' };
  const oldText = String(change.rules_replace_old || '');
  const newText = String(change.rules_replace_new || '');
  if (oldText && !String(currentRulesText).includes(oldText)) {
    return { error: 'The text to replace is not in the rules any more.' };
  }
  if (!Object.keys(values).length && !append && !oldText) return { proposal: null };
  const summary = String(change.summary || '').trim().slice(0, 600) || 'Change the assistant\'s settings.';
  return {
    proposal: {
      summary,
      settings: values,
      rulesAppend: append || null,
      rulesReplace: oldText ? { old: oldText.slice(0, MAX_RULES_ADD), new: newText.slice(0, MAX_RULES_ADD) } : null,
    },
  };
}

/** The rules text after a proposal, or null when the proposal does not touch it. */
function rulesAfter(rulesText, proposal, today = new Date()) {
  let text = String(rulesText || '');
  let changed = false;
  if (proposal?.rulesReplace?.old) {
    if (!text.includes(proposal.rulesReplace.old)) return { error: 'The text to replace is not in the rules any more.' };
    text = text.replace(proposal.rulesReplace.old, proposal.rulesReplace.new || '');
    changed = true;
  }
  if (proposal?.rulesAppend) {
    const date = today.toISOString().slice(0, 10);
    if (!text.includes(STANDING_HEADING)) text = `${text.trimEnd()}\n\n${STANDING_HEADING}\n`;
    text = `${text.trimEnd()}\n- (${date}) ${proposal.rulesAppend}`;
    changed = true;
  }
  if (!changed) return { text: null };
  if (text.length > rules.MAX_RULES_CHARS) return { error: 'The rules would become too long; remove something first.' };
  return { text };
}

/** Plain words for the owner: what ✅ will change. */
function describeProposal(proposal) {
  if (!proposal) return '';
  const lines = [`Change: ${proposal.summary}`];
  for (const [key, value] of Object.entries(proposal.settings || {})) {
    lines.push(`• ${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`);
  }
  if (proposal.rulesAppend) lines.push(`• new standing order: ${proposal.rulesAppend}`);
  if (proposal.rulesReplace) lines.push(`• in the rules, "${proposal.rulesReplace.old.slice(0, 200)}" becomes "${proposal.rulesReplace.new.slice(0, 200)}"`);
  return lines.join('\n');
}

module.exports = {
  CHAT_KEYS, STANDING_HEADING, normaliseProposal, rulesAfter, describeProposal,
};
