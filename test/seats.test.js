import test from 'node:test';
import assert from 'node:assert/strict';
import { NUM_CLASSES as NC } from '../src/engine.js';
import { buildFieldTables, handValue } from '../src/model.js';
import {
  LO_OF, layout, emptyPopulation, priorFromBlind, drawChances, showdownChances, fieldSummary,
  sequenceValue, forEachSequence, seqId, situationIn, situationChances, sitOf,
} from '../src/seats.js';

test('counts of situations, states and sequence places', () => {
  assert.deepEqual([2, 3, 4].map((N) => layout(N).sits.length), [6, 21, 56]);
  assert.deepEqual([2, 3, 4].map((N) => layout(N).states.length), [36, 156, 476]);
  assert.deepEqual([2, 3, 4].map((N) => layout(N).seqTotal), [36, 228, 1252]);
});

// A made-up blind population for a table of `players`.
function fake(players) {
  const byDraw = new Float32Array(6 * 8 * NC);
  const off = (players - 2) * 8 * NC;
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let total = 0;
  for (let j = 0; j < 8 * NC; j += 41) { byDraw[off + j] = rnd(); total += byDraw[off + j]; }
  for (let j = 0; j < 8 * NC; j++) byDraw[off + j] *= 0.5 / total;
  const pDraw = [0, 1, 2, 3].map((d) => {
    let s = 0;
    for (let j = 0; j < 2 * NC; j++) s += byDraw[off + d * 2 * NC + j];
    return s + 0.05;
  });
  const meta = { ante: 1, cost1: 3, cost2: 6, players: { [players]: { foldPre: 1 - pDraw.reduce((a, b) => a + b, 0), pDraw } } };
  return { byDraw, meta };
}

test('sequences are numbered in visiting order and their chances add up', () => {
  const L = layout(4);
  const { byDraw, meta } = fake(4);
  const prior = priorFromBlind(byDraw, meta, 4);
  const pop = emptyPopulation(L);
  pop.pStay.fill(prior.pStay);
  const pDraw = drawChances(pop, prior, L);
  let id = 0;
  const sums = new Map();
  forEachSequence(L, pDraw, (q, n, pre, weight) => {
    for (let p = 0; p < n; p++, id++) {
      assert.equal(seqId(L, q.slice(0, n), p), id);
      const key = situationIn(L, q, n, p) * 4 + q[p];
      sums.set(key, (sums.get(key) || 0) + weight[p]);
    }
  });
  assert.equal(id, L.seqTotal);
  assert.equal(sums.size, L.sits.length * 4);
  for (const x of sums.values()) assert.ok(Math.abs(x - 1) < 1e-9);
  // Each seat's situations cover everything that can happen.
  const P = situationChances(L, pop.pStay, pDraw), S = L.sits.length;
  for (let seat = 0; seat < 4; seat++) {
    let s = 0;
    for (let i = 0; i < S; i++) s += P[seat * S + i];
    assert.ok(Math.abs(s - 1) < 1e-9);
  }
  // The first seat never sees an earlier draw.
  assert.ok(Math.abs(P[sitOf(L, [0, 0, 0, 0], 3)] - prior.pStay ** 3) < 1e-9);
});

test('before anything is learned about seats, values match the opponent-information tables', () => {
  const N = 4;
  const L = layout(N);
  const { byDraw, meta } = fake(N);
  const prior = priorFromBlind(byDraw, meta, N);
  const pop = emptyPopulation(L);
  const chances = showdownChances(pop, prior, L), summary = fieldSummary(chances, L);
  const value = new Float64Array(NC), declare = new Uint8Array(NC), show = new Uint8Array(NC);
  const names = ['pat', 'draw1', 'draw2', 'draw3'];
  for (const [q, p] of [[[1], 0], [[1, 3], 0], [[0, 1, 1], 2], [[3, 2, 1, 0], 1]]) {
    sequenceValue(chances, summary, L, meta, q, q.length, p, value, declare, show);
    const field = q.filter((_, j) => j !== p).map((d) => names[d]);
    while (field.length < N - 1) field.push('fold');
    const T = buildFieldTables(byDraw, N, meta, field);
    for (let h = 0; h < NC; h += 13) {
      const want = handValue(h | (LO_OF[h] << 16), T);
      assert.ok(Math.abs(value[h] - want) < 1e-4, `${q} ${p} ${h}: ${value[h]} vs ${want}`);
    }
  }
});

test('a later seat predicts earlier draws from the situation the earlier player was in', () => {
  const L = layout(3), S = L.sits.length;
  // Draw chances that differ by situation.
  const pDraw = new Float64Array(S * 4);
  for (let s = 0; s < S; s++) {
    const raw = [1 + s, 2, 3 + (s % 3), 1];
    const tot = raw.reduce((a, b) => a + b, 0);
    raw.forEach((x, d) => { pDraw[s * 4 + d] = x / tot; });
  }
  const pStay = [0.5, 0.6, 0.7];
  const P = situationChances(L, pStay, pDraw);
  // Dealer, first seat stayed and drew 2, second seat folded: the first seat had one player behind.
  const first = sitOf(L, [0, 0, 0, 0], 1);
  assert.ok(Math.abs(P[2 * S + sitOf(L, [0, 0, 1, 0], 0)]
    - (0.5 * 0.4 * pDraw[first * 4 + 2] + 0.5 * 0.6 * pDraw[first * 4 + 2])) < 1e-12);
  // Dealer, both stayed, first stood pat then second drew 1 (or the other way round).
  const a = sitOf(L, [0, 0, 0, 0], 2);
  const want = 0.5 * 0.6 * (pDraw[a * 4 + 0] * pDraw[sitOf(L, [1, 0, 0, 0], 1) * 4 + 1]
    + pDraw[a * 4 + 1] * pDraw[sitOf(L, [0, 1, 0, 0], 1) * 4 + 0]);
  assert.ok(Math.abs(P[2 * S + sitOf(L, [1, 1, 0, 0], 0)] - want) < 1e-12);
});
