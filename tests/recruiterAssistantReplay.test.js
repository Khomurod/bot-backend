'use strict';

/**
 * Recruiter Assistant paid replay (migration 0128): the request is checked,
 * the cap is at most $3, and the stored table has no message text but says
 * whether the new draft would go by itself. Pure; made-up ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanRequest, cleanRow } = require('../services/recruiterAssistant/replay');

test('a replay is 1 to 80 cases of a known kind, capped at $3', () => {
  const ok = cleanRequest({ cases: [
    { name: 'notice', notice: 1190435, expect: { hiring_post: true, nonsense: 1 } },
    { name: 'band', band: { from: '2026-12-08', to: '2026-12-10', min: 80, max: 84 } },
    { name: 'relay', hiringMessageId: 3888, expect: { relay: 'approved' } },
    { name: 'by time', at: '2026-12-09T12:00:05Z', chat: 'Rec', expect: {} },
  ] });
  assert.deepEqual(ok.cases[3], { name: 'by time', at: '2026-12-09T12:00:05.000Z', chat: 'Rec', expect: {} });
  assert.equal(ok.capUsd, 3);
  assert.deepEqual(ok.cases[0], { name: 'notice', notice: '1190435', eventId: null, expect: { hiring_post: true } });
  assert.equal(ok.cases[2].hiringMessageId, '3888');
  for (const bad of [{ cases: [] }, { cases: [{ name: 'x' }] }, { cases: [{ notice: 5 }], capUsd: 4 },
    { cases: [{ band: { from: 'monday', to: '2026-12-10', min: 80, max: 84 } }] }]) {
    assert.throws(() => cleanRequest(bad));
  }
});

test('a row keeps no message text and says whether it would now go by itself', () => {
  const simple = cleanRow({ name: 'c', kind: 'chat', eventId: '300', outcome: 'pass', action: 'reply', replyType: 'checking',
    confidence: 82, held: [], messages: ['got you, checking'], checks: { reply_type: true } }, 85);
  assert.equal(simple.messages, undefined);
  assert.deepEqual([simple.bar, simple.wouldAuto], [80, true]);
  const money = cleanRow({ name: 'm', kind: 'chat', action: 'reply', replyType: 'money', confidence: 84, messages: ['80 cpm'] }, 85);
  assert.deepEqual([money.bar, money.wouldAuto], [85, false]);
  const held = cleanRow({ name: 'h', kind: 'chat', action: 'reply', replyType: 'checking', confidence: 95, messages: ['checking'],
    held: ['pre-send: bro_to_woman'] }, 85);
  assert.equal(held.wouldAuto, false);
  assert.equal(cleanRow({ name: 'r', kind: 'relay', outcome: 'weird' }, 85).outcome, 'error');
});
