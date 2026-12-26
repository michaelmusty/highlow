import test from 'node:test';
import assert from 'node:assert/strict';
import { NUM_CLASSES } from '../src/engine.js';
import { buildTables, buildFieldTables, handValue, declareOf } from '../src/model.js';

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

// A made-up population split by cards drawn, for a four-player table.
function fakeByDraw(players) {
  const byDraw = new Float32Array(6 * 8 * NUM_CLASSES);
  const off = (players - 2) * 8 * NUM_CLASSES;
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let total = 0;
  for (let j = 0; j < 8 * NUM_CLASSES; j += 37) { byDraw[off + j] = rnd(); total += byDraw[off + j]; }
  for (let j = 0; j < 8 * NUM_CLASSES; j++) byDraw[off + j] *= 0.5 / total; // 50% reach showdown
  const pDraw = [0, 1, 2, 3].map((d) => {
    let s = 0;
    for (let j = 0; j < 2 * NUM_CLASSES; j++) s += byDraw[off + d * 2 * NUM_CLASSES + j];
    return s + 0.05; // 5% per draw count fold after drawing
  });
  const foldPre = 1 - pDraw.reduce((x, y) => x + y, 0);
  return { byDraw, meta: { ante: 1, cost1: 3, cost2: 6, players: { [players]: { foldPre, pDraw } } } };
}

test('knowing nothing about opponents matches the plain tables', () => {
  const { byDraw, meta } = fakeByDraw(4);
  const cH = new Float64Array(NUM_CLASSES), cL = new Float64Array(NUM_CLASSES);
  for (let d = 0; d < 4; d++) for (let i = 0; i < NUM_CLASSES; i++) {
    cH[i] += byDraw[2 * 8 * NUM_CLASSES + d * 2 * NUM_CLASSES + i];
    cL[i] += byDraw[2 * 8 * NUM_CLASSES + (d * 2 + 1) * NUM_CLASSES + i];
  }
  const plain = buildTables(cH, cL, 4, { cost1: 3, cost2: 6, foldPre: meta.players[4].foldPre });
  const field = buildFieldTables(byDraw, 4, meta, ['unknown', 'unknown', 'unknown']);
  for (let i = 0; i < NUM_CLASSES; i += 11) {
    assert.ok(Math.abs(plain.vH[i] - field.vH[i]) < 1e-6, `vH ${i}: ${plain.vH[i]} vs ${field.vH[i]}`);
    assert.ok(Math.abs(plain.vL[i] - field.vL[i]) < 1e-6);
    const p = pack(i, NUM_CLASSES - 1 - i);
    assert.ok(Math.abs(handValue(p, plain) - handValue(p, field)) < 1e-6);
    const q = pack(top - (i % 50), top - (i % 70));
    assert.ok(Math.abs(handValue(q, plain) - handValue(q, field)) < 1e-6);
  }
});

test('seeing everyone fold leaves the antes; averaging over what you might see changes nothing', () => {
  const { byDraw, meta } = fakeByDraw(4);
  const alone = buildFieldTables(byDraw, 4, meta, ['fold', 'fold', 'fold']);
  near(alone.vH[0], 13);
  near(handValue(pack(0, 0), alone), 7);
  // One opponent, type unknown = fold / pat / draw 1 / draw 2 / draw 3 weighted by their chances.
  const two = fakeByDraw(2);
  const { foldPre, pDraw } = two.meta.players[2];
  const unknown = buildFieldTables(two.byDraw, 2, two.meta, ['unknown']);
  const seen = ['pat', 'draw1', 'draw2', 'draw3'].map((t) => buildFieldTables(two.byDraw, 2, two.meta, [t]));
  const folded = buildFieldTables(two.byDraw, 2, two.meta, ['fold']);
  for (let i = 0; i < NUM_CLASSES; i += 101) {
    let mix = foldPre * folded.vH[i];
    seen.forEach((T, d) => { mix += pDraw[d] * T.vH[i]; });
    assert.ok(Math.abs(mix - unknown.vH[i]) < 1e-6, `${mix} vs ${unknown.vH[i]}`);
  }
});
