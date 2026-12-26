// Find how "sensible" players draw and declare, for 2..7 players.
//
// For each table size we look for a self-consistent population: everyone picks the draw
// (and then the declare) that maximises their own expected pot share against opponents
// who do the same. Found by fictitious play: best-respond to the average of all previous
// best responses. See src/model.js for the simplifications.
//
// Usage: node scripts/solve.js [iterations=12] [players...=2..7]
// Writes data/population.bin (used by the web app), data/strategy-N.bin, data/summary.json.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import {
  CARD_KEY, CARD_SUIT, KEEP_MASKS, NUM_CLASSES, evaluate,
} from '../src/engine.js';
import {
  buildTables, sumDrawValues, forEachDraw, handValue, DRAW_TOTALS,
} from '../src/model.js';
import { canonicalHands, decodeHand } from './canonical.js';

const DEALS = 2598960;

if (isMainThread) {
  const iterations = Number(process.argv[2] || 12);
  const sizes = process.argv.slice(3).map(Number);
  if (!sizes.length) sizes.push(2, 3, 4, 5, 6, 7);

  const { codes, mult } = canonicalHands();
  const threads = os.availableParallelism();
  const slices = Array.from({ length: threads }, (_, w) => {
    const idx = [];
    for (let i = w; i < codes.length; i += threads) idx.push(i);
    return idx;
  });
  const workers = slices.map((idx) => new Worker(new URL(import.meta.url), {
    workerData: { codes: idx.map((i) => codes[i]), mult: idx.map((i) => mult[i]) },
  }));
  const ask = (msg) => Promise.all(workers.map((w) => new Promise((resolve, reject) => {
    w.once('message', resolve);
    w.once('error', reject);
    w.postMessage(msg);
  })));

  // Starting guess: everyone stands pat and declares whichever way their hand ranks better.
  const patH = new Float64Array(NUM_CLASSES), patL = new Float64Array(NUM_CLASSES);
  const pats = Array.from(codes, (code) => evaluate(decodeHand(code)));
  pats.forEach((p, i) => { patH[p.hi] += mult[i] / DEALS; patL[p.lo] += mult[i] / DEALS; });
  const cdf = (c) => { const out = new Float64Array(NUM_CLASSES); let s = 0; c.forEach((x, i) => { out[i] = s; s += x; }); return out; };
  const cdfH = cdf(patH), cdfL = cdf(patL);

  fs.mkdirSync('data', { recursive: true });
  const summary = {};
  const popOut = new Float32Array(6 * 2 * NUM_CLASSES);
  if (fs.existsSync('data/population.bin')) {
    popOut.set(new Float32Array(fs.readFileSync('data/population.bin').buffer.slice(0, popOut.byteLength)));
  }
  if (fs.existsSync('data/summary.json')) Object.assign(summary, JSON.parse(fs.readFileSync('data/summary.json')));

  for (const N of sizes) {
    const k = N - 1;
    let cH = new Float64Array(NUM_CLASSES), cL = new Float64Array(NUM_CLASSES);
    pats.forEach((p, i) => {
      if (cdfH[p.hi] >= cdfL[p.lo]) cH[p.hi] += mult[i] / DEALS; else cL[p.lo] += mult[i] / DEALS;
    });
    console.log(`\n${N} players`);
    let last;
    for (let it = 1; it <= iterations + 1; it++) {
      const final = it > iterations;
      const t0 = Date.now();
      const res = await ask({ cH, cL, k, final });
      const sum = (f) => res.reduce((s, r) => s + f(r), 0);
      const ev = sum((r) => r.ev);
      const changed = sum((r) => r.changed);
      last = { res, ev };
      console.log(`  ${final ? 'final' : 'iter ' + String(it).padStart(2)}: mean pot share ${(ev * 100).toFixed(2)}% (fair = ${(100 / N).toFixed(2)}%), draw changed for ${(changed * 100).toFixed(2)}% of deals, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      if (final) break;
      // Fictitious play: average the best responses seen so far.
      const brH = new Float64Array(NUM_CLASSES), brL = new Float64Array(NUM_CLASSES);
      for (const r of res) for (let i = 0; i < NUM_CLASSES; i++) { brH[i] += r.brH[i]; brL[i] += r.brL[i]; }
      const step = 1 / it;
      for (let i = 0; i < NUM_CLASSES; i++) {
        cH[i] += step * (brH[i] - cH[i]);
        cL[i] += step * (brL[i] - cL[i]);
      }
    }
    // Save.
    const { res } = last;
    const off = (N - 2) * 2 * NUM_CLASSES;
    popOut.set(cH, off); popOut.set(cL, off + NUM_CLASSES);
    const best = new Uint8Array(codes.length);
    res.forEach((r, w) => slices[w].forEach((i, j) => { best[i] = r.best[j]; }));
    fs.writeFileSync(`data/strategy-${N}.bin`, best);
    const agg = (name, len) => Array.from({ length: len }, (_, i) => +res.reduce((s, r) => s + r[name][i], 0).toFixed(5));
    summary[N] = {
      iterations,
      meanPotShare: +last.ev.toFixed(5),
      drawShare: agg('drawW', 4), // chance a dealt hand draws 0, 1, 2, 3
      declareShare: agg('declW', 3), // chance a final hand declares high, low, both
    };
    console.log(`  draws 0/1/2/3: ${summary[N].drawShare.map((x) => (x * 100).toFixed(1) + '%').join(' ')}   declares high/low/both: ${summary[N].declareShare.map((x) => (x * 100).toFixed(1) + '%').join(' ')}`);
    fs.writeFileSync('data/population.bin', Buffer.from(popOut.buffer));
    fs.writeFileSync('data/summary.json', JSON.stringify(summary, null, 2) + '\n');
  }
  workers.forEach((w) => w.terminate());
} else {
  const { codes, mult } = workerData;
  const hands = codes.map(decodeHand);
  const deckKey = new Uint32Array(47), deckSuit = new Uint8Array(47);
  const prev = new Uint8Array(hands.length);
  parentPort.on('message', ({ cH, cL, k }) => {
    const T = buildTables(cH, cL, k);
    const brH = new Float64Array(NUM_CLASSES), brL = new Float64Array(NUM_CLASSES);
    const best = new Uint8Array(hands.length);
    const drawW = [0, 0, 0, 0], declW = [0, 0, 0];
    let ev = 0, changed = 0;
    for (let i = 0; i < hands.length; i++) {
      const hand = hands[i];
      let n = 0;
      for (let c = 0; c < 52; c++) {
        if (!hand.includes(c)) { deckKey[n] = CARD_KEY[c]; deckSuit[n] = CARD_SUIT[c]; n++; }
      }
      let bestEv = -1, bestMask = 0, bKey = 0, bSuits = 0, bD = 0;
      for (const mask of KEEP_MASKS) {
        let key = 0, suits = 0, d = 5;
        for (let j = 0; j < 5; j++) {
          if (mask & (1 << j)) { key += CARD_KEY[hand[j]]; suits |= CARD_SUIT[hand[j]]; d--; }
        }
        const v = sumDrawValues(key, suits, d, deckKey, deckSuit, 47, T) / DRAW_TOTALS[d];
        if (v > bestEv + 1e-12) { bestEv = v; bestMask = mask; bKey = key; bSuits = suits; bD = d; }
      }
      const w = mult[i] / DEALS;
      ev += w * bestEv;
      if (bestMask !== prev[i]) changed += w;
      prev[i] = best[i] = bestMask;
      drawW[bD] += w;
      // Add this hand's final-hand distribution to the best-response population.
      const wo = w / DRAW_TOTALS[bD];
      forEachDraw(bKey, bSuits, bD, deckKey, deckSuit, 47, (packed) => {
        const h = packed & 0xffff, l = packed >>> 16;
        const v = handValue(packed, T);
        if (v === T.vH[h]) { brH[h] += wo; declW[0] += wo; }
        else if (v === T.vL[l]) { brL[l] += wo; declW[1] += wo; }
        else { brH[h] += wo; brL[l] += wo; declW[2] += wo; }
      });
    }
    parentPort.postMessage({ ev, changed, brH, brL, best, drawW, declW });
  });
}
