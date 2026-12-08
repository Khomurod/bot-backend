'use strict';

/**
 * Recruiter Assistant, cheapest first (migration 0122): "cascade" is a model
 * the owner may choose, the trial is a plain switch, and what the worker
 * reports about each model's part (tiers, trial) is checked field by field.
 * The SQL of the 7-day stats is in tests/recruiterAssistantCascadePg.test.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../lib/recruiterAssistant/settingsRules');
const { validate } = require('../services/recruiterAssistant/events');
const { normaliseProposal } = require('../lib/recruiterAssistant/proposals');

test('"cascade" is a model choice and the trial a switch, from the page and from the chat', () => {
  assert.equal(rules.validatePatch({ model: 'cascade' }).values.model, 'cascade');
  assert.match(rules.validatePatch({ model: 'gpt-5' }).error, /listed Claude models/);
  assert.equal(rules.validatePatch({ cascadeTrial: 1 }).values.cascadeTrial, true);
  assert.deepEqual(normaliseProposal({ kind: 'change', settings: [{ key: 'cascadeTrial', value: 'true' }] }).proposal.settings,
    { cascadeTrial: true });
});

test('each model\'s part is kept only as known, bounded fields', () => {
  const body = {
    eventKey: 'k1', source: 'chat', chatId: '501', outcome: 'decided', action: 'reply', messageIds: ['7'],
    draft: {
      messages: ['still available?'], confidence: 90,
      tiers: [
        { model: 'claude-haiku-5-5', action: 'reply', confidence: 70, costUsd: 0.0003, extra: 'dropped' },
        { model: 'claude-sonnet-5-5', action: 'reply', confidence: 90, costUsd: 0.004 },
        { model: 'bad model!', action: 'reply' },
        { model: 'claude-opus-5-5', costUsd: 'lots' },
      ],
      trial: { model: 'claude-haiku-5-5', action: 'send_money', confidence: 150, stands: true, agrees: 'yes', costUsd: 0.0002 },
    },
  };
  const { draft } = validate(body, 'auto');
  assert.deepEqual(draft.tiers, [
    { model: 'claude-haiku-5-5', action: 'reply', confidence: 70, costUsd: 0.0003 },
    { model: 'claude-sonnet-5-5', action: 'reply', confidence: 90, costUsd: 0.004 },
  ]);
  assert.deepEqual(draft.trial, { model: 'claude-haiku-5-5', costUsd: 0.0002, stands: true });
});
