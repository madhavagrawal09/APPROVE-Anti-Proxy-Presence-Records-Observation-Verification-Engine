import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshRetry } from '../src/qrRetry.ts';

test('auto retry only submits a different QR for the original class', () => {
  const first = { session: '42', proof: 'first-code' };
  assert.equal(freshRetry(first, first), false);
  assert.equal(freshRetry(first, { session: '41', proof: 'fresh-code' }), false);
  assert.equal(freshRetry(first, { session: null, proof: 'fresh-code' }), false);
  assert.equal(freshRetry(first, null), false);
  assert.equal(freshRetry(first, { session: '42', proof: 'fresh-code' }), true);
});
