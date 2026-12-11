'use strict';

/**
 * "Talk to the assistant" (11 December 2026): several changes in one proposal, applied by one ✅.
 * Made-up rules text.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const proposals = require('../lib/recruiterAssistant/proposals');

const RULES = 'Who we hire: company drivers. 500 miles a day is fine.';
const THREE = {
  kind: 'change',
  summary: 'lease only for teams, small pets OK, 500 miles = no',
  settings: [{ key: 'maxCpm', value: '85' }, { key: 'dailyBudgetUsd', value: '25' }],
  rules_add: ['Lease only for team drivers.', 'Small pets in the truck are OK.'],
  rules_replace: [{ old: '500 miles a day is fine.', new: '500 miles a day is a no.' }],
};

test('one message, several changes: one proposal, one ✅ for all of them', () => {
  const { proposal, error } = proposals.normaliseProposal(THREE, RULES);
  assert.equal(error, undefined);
  assert.deepEqual(proposal.settings, { maxCpm: 85, dailyBudgetUsd: 25 });
  assert.equal(proposal.rulesAdds.length, 2);
  const words = proposals.describeProposal(proposal);
  assert.match(words, /• maxCpm: 85/);
  assert.match(words, /• new standing order: Small pets in the truck are OK\./);
  assert.match(words, /"500 miles a day is fine\." becomes "500 miles a day is a no\."/);
  assert.match(words, /One ✅ applies all 5; ✖ changes nothing\./);
  const { text } = proposals.rulesAfter(RULES, proposal, new Date('2026-12-11T12:00:00Z'));
  assert.equal(text, 'Who we hire: company drivers. 500 miles a day is a no.\n\n'
    + `${proposals.STANDING_HEADING}\n- (2026-12-11) Lease only for team drivers.\n- (2026-12-11) Small pets in the truck are OK.`);
});

test('one bad item is named, and nothing is proposed', () => {
  const budget = proposals.normaliseProposal({ ...THREE, settings: [{ key: 'maxCpm', value: '85' }, { key: 'dailyBudgetUsd', value: '500' }] }, RULES);
  assert.equal(budget.proposal, undefined);
  assert.match(budget.error, /the setting dailyBudgetUsd: .*between 1 and 100.*nothing will change/i);
  const owner = proposals.normaliseProposal({ ...THREE, settings: [{ key: 'telegramSession', value: '"x"' }] }, RULES);
  assert.match(owner.error, /"telegramSession" cannot be changed/);
  const missing = proposals.normaliseProposal({ ...THREE, rules_replace: [{ old: '600 miles', new: 'x' }] }, RULES);
  assert.match(missing.error, /the rules edit "600 miles": that text is not in the rules any more; nothing will change/);
  const many = proposals.normaliseProposal({ kind: 'change', rules_add: Array.from({ length: 13 }, (_, i) => `Rule ${i}.`) }, RULES);
  assert.match(many.error, /At most 12 changes at once/);
});

test('edits apply in order, and a stored proposal is applied whole or not at all', () => {
  const chained = proposals.normaliseProposal({
    kind: 'change', rules_replace: [{ old: '500 miles', new: '600 miles' }, { old: '600 miles a day', new: '700 miles a day' }],
  }, RULES);
  assert.equal(proposals.rulesAfter(RULES, chained.proposal).text, 'Who we hire: company drivers. 700 miles a day is fine.');
  // The rules changed between the proposal and the ✅: the second edit no longer finds its text.
  const after = proposals.rulesAfter('Who we hire: company drivers.', chained.proposal);
  assert.match(after.error, /is not in the rules any more/);
  assert.equal(after.text, undefined, 'nothing is applied');
});

test('the weekly digest and older stored proposals still work', () => {
  const { proposal } = proposals.normaliseProposal({ kind: 'change', summary: 's', rules_append: 'Answer within the hour.' }, RULES);
  assert.deepEqual(proposal.rulesAdds, ['Answer within the hour.']);
  const old = { summary: 's', settings: {}, rulesAppend: 'Old order.', rulesReplace: { old: 'company drivers', new: 'company drivers and O/O' } };
  assert.match(proposals.rulesAfter(RULES, old).text, /company drivers and O\/O[\s\S]*- \(\d{4}-\d{2}-\d{2}\) Old order\./);
  assert.match(proposals.describeProposal(old), /new standing order: Old order\./);
});
