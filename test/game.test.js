import test from 'node:test';
import assert from 'node:assert/strict';
import { settle, HIGH, LOW, BOTH, makeRng } from '../src/game.js';

const e = (hi, lo, declare) => ({ hi, lo, declare });

test('high and low split the pot; ties split a half', () => {
  assert.deepEqual(settle(20, [e(5, 0, HIGH), e(3, 0, HIGH), e(0, 7, LOW)]), [10, 0, 10]);
  assert.deepEqual(settle(20, [e(5, 0, HIGH), e(5, 0, HIGH), e(0, 7, LOW)]), [5, 5, 10]);
});

test('an uncontested direction takes everything', () => {
  assert.deepEqual(settle(20, [e(5, 0, HIGH), e(3, 0, HIGH)]), [20, 0]);
  assert.deepEqual(settle(12, [e(1, 1, LOW)]), [12]);
  assert.deepEqual(settle(12, []), []);
});

test('both ways must win each side outright', () => {
  assert.deepEqual(settle(20, [e(9, 9, BOTH), e(5, 0, HIGH), e(0, 7, LOW)]), [20, 0, 0]);
  // Ties the low: wins nothing, and the others settle as if they were alone.
  assert.deepEqual(settle(20, [e(9, 7, BOTH), e(5, 0, HIGH), e(0, 7, LOW)]), [0, 10, 10]);
  // Beaten for high.
  assert.deepEqual(settle(20, [e(4, 9, BOTH), e(5, 0, HIGH)]), [0, 20]);
});

test('the random number generator is repeatable', () => {
  const a = makeRng(42), b = makeRng(42);
  for (let i = 0; i < 5; i++) { const x = a(); assert.equal(x, b()); assert.ok(x >= 0 && x < 1); }
});
