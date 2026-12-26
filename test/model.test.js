import test from 'node:test';
import assert from 'node:assert/strict';
import { NUM_CLASSES } from '../src/engine.js';
import { buildTables, handValue, declareOf } from '../src/model.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const top = NUM_CLASSES - 1;
const pack = (h, l) => h | (l << 16);

test('pot accounting against opponents who always show down the worst high', () => {
  const cH = new Float64Array(NUM_CLASSES), cL = new Float64Array(NUM_CLASSES);
  cH[0] = 1;
  const T = buildTables(cH, cL, 4, { cost1: 3, cost2: 6, foldPre: 0 });
  // Pot: 4 antes + 4 players * $9 = $40.
  near(T.vH[top], 40); // beat all three for high, and nobody went low
  near(T.vL[top], 20); // low is uncontested: half the pot
  near(T.vH[0], 10); // four-way tie for the whole pot
  near(handValue(pack(top, 0), T), 34);
  assert.equal(declareOf(pack(top, 0), T), 0);
  assert.equal(declareOf(pack(0, top), T), 1);
});

test('opponents who always fold leave the antes', () => {
  const z = new Float64Array(NUM_CLASSES);
  const T = buildTables(z, z, 4, { cost1: 3, cost2: 6, foldPre: 1 });
  near(T.vH[0], 13); // 4 antes + our own $9 back
  near(handValue(pack(0, 0), T), 7);
});

test('opponents who draw and then fold leave their draw money', () => {
  const z = new Float64Array(NUM_CLASSES);
  const T = buildTables(z, z, 4, { cost1: 3, cost2: 6, foldPre: 0 });
  near(T.vH[0], 4 + 9 + 3 * 3);
});

test('both ways needs to beat both sides outright', () => {
  const cH = new Float64Array(NUM_CLASSES), cL = new Float64Array(NUM_CLASSES);
  cH[100] = 0.5; cL[100] = 0.5;
  const T = buildTables(cH, cL, 2, { cost1: 0, cost2: 0, foldPre: 0 });
  near(handValue(pack(top, top), T), 2); // scoops either way
  // Declaring high: the whole $2 when the opponent also went high, half when they went low.
  // Both ways would tie the low half the time and lose everything, so high is better.
  near(handValue(pack(top, 100), T), 2 * 0.5 + 1 * 0.5);
  assert.equal(declareOf(pack(top, 100), T), 0);
});
