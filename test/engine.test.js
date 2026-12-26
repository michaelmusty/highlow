import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluate, parseHand, analyzeHand, describeLo, describeHi,
  HI_CAT, LO_BIN, NUM_CLASSES, KEEP_MASKS,
} from '../src/engine.js';

const hi = (s) => evaluate(parseHand(s)).hi;
const lo = (s) => evaluate(parseHand(s)).lo;

test('all 2,598,960 hands: category frequencies', () => {
  const hiCounts = new Array(9).fill(0);
  const loCounts = new Array(12).fill(0);
  for (let a = 0; a < 48; a++) for (let b = a + 1; b < 49; b++) for (let c = b + 1; c < 50; c++)
    for (let d = c + 1; d < 51; d++) for (let e = d + 1; e < 52; e++) {
      const v = evaluate([a, b, c, d, e]);
      hiCounts[HI_CAT[v.hi]]++;
      loCounts[LO_BIN[v.lo]]++;
    }
  assert.deepEqual(hiCounts, [1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40]);
  // No-pair lows by top card: (C(top-1,4) - 1 straight) * (4^5 - 4 flushes), ace low.
  const noPair = [5, 6, 7, 8, 9, 10, 11, 12].map((t) => {
    const c4 = (t * (t - 1) * (t - 2) * (t - 3)) / 24;
    return (c4 - 1) * 1020;
  });
  assert.deepEqual(loCounts.slice(0, 8), noPair);
  assert.deepEqual(loCounts.slice(8, 11), [1098240, 123552, 54912]);
  // Low has 9 straights (no ace-high straight): 9*1020 straights, 5148-36 flushes, 36 SF.
  assert.equal(loCounts[11], 9 * 1020 + (5148 - 36) + 3744 + 624 + 36);
});

test('low ordering', () => {
  assert.equal(lo('As 2d 3c 4h 6s'), NUM_CLASSES - 1); // the nuts
  assert.equal(describeLo(NUM_CLASSES - 1), 'No pair 6432A');
  assert.ok(lo('As 2d 3c 4h 6s') > lo('As 2d 3c 5h 6s'));
  assert.ok(lo('As 2d 3c 5h 6s') > lo('As 2d 4c 5h 6s'));
  assert.ok(lo('2s 3d 4c 5h 6s') < lo('Ks Qd Jc 9h 8s')); // straight loses to any no-pair
  assert.ok(lo('As 2d 3c 4h 5s') < lo('Ks Kd Kc 9h 8s')); // wheel is a straight for low
  assert.ok(lo('As 2s 3s 4s 6s') < lo('As 2d 3c 4h 5s')); // flush is worse than straight
  assert.ok(lo('As Ad 3c 4h 5s') > lo('2s 2d 3c 4h 5s')); // aces are the lowest pair
  assert.ok(lo('Ks Qd Jc Th As') > lo('As Ad 2c 3h 4s')); // AKQJT is K-high no pair for low
  assert.ok(lo('7s 5d 4c 3h 2s') > lo('7s 6d 3c 2h As'));
});

test('high ordering', () => {
  assert.equal(hi('As Ks Qs Js Ts'), NUM_CLASSES - 1);
  assert.equal(describeHi(NUM_CLASSES - 1), 'Straight flush AKQJT');
  assert.ok(hi('As 2d 3c 4h 5s') > hi('Ks Kd Kc 9h 8s')); // wheel is a straight
  assert.ok(hi('2s 3d 4c 5h 6s') > hi('As 2d 3c 4h 5s'));
  assert.ok(hi('As Ad 3c 4h 5s') > hi('Ks Kd Qc Jh Ts'));
  assert.ok(hi('As 2s 3s 4s 6s') > hi('As Kd Qc Jh Ts'));
});

test('draw analysis', () => {
  assert.equal(KEEP_MASKS.length, 26);
  const opts = analyzeHand(parseHand('As 2d 3c 4h Ks'));
  const draw1 = opts.find((o) => o.draw === 1 && o.discards[0] === parseHand('Ks')[0]);
  assert.equal(draw1.total, 47);
  // Catching a 6 (4), 7, 8, 9, T, J, Q (4 each), K (3) makes a no-pair low; a 5 makes a straight.
  assert.deepEqual(Array.from(draw1.lo.slice(0, 8)), [4, 4, 4, 4, 4, 4, 4, 3]);
  assert.equal(draw1.lo[8], 12); // pairs
  assert.equal(draw1.lo[11], 4); // straight
  assert.equal(draw1.hi[4], 4);
  for (const o of opts) {
    assert.equal(o.hi.reduce((s, x) => s + x, 0), o.total);
    assert.equal(o.lo.reduce((s, x) => s + x, 0), o.total);
  }
  const full = analyzeHand(parseHand('As 2d 3c 4h Ks'), { full: true });
  assert.equal(full[0].hi.length, NUM_CLASSES);
});
