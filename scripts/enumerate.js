// Exhaustive run: every distinct starting hand (suits interchangeable), every draw option
// under the three-card limit, every possible outcome. Proves the whole game tree at the
// draw is cheap to enumerate exactly, and cross-checks the totals.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import {
  CARD_KEY, CARD_SUIT, BIN_TABLE, KEEP_MASKS, HI_CATEGORIES, LO_BINS, countDraws,
} from '../src/engine.js';
import { canonicalHands, decodeHand } from './canonical.js';

if (isMainThread) {
  const t0 = Date.now();
  const { codes, mult } = canonicalHands();
  console.log(`${codes.length.toLocaleString()} distinct starting hands (${((Date.now() - t0) / 1000).toFixed(1)}s to canonicalise)`);

  const threads = os.availableParallelism();
  const t1 = Date.now();
  const results = await Promise.all(Array.from({ length: threads }, (_, w) => new Promise((resolve, reject) => {
    // Interleave so every worker gets a similar mix of hands.
    const idx = [];
    for (let i = w; i < codes.length; i += threads) idx.push(i);
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { codes: idx.map((i) => codes[i]), mult: idx.map((i) => mult[i]) },
    });
    worker.on('message', resolve);
    worker.on('error', reject);
  })));
  const secs = (Date.now() - t1) / 1000;

  // Aggregate by number of cards drawn, weighting each hand by its multiplicity.
  const outcomes = results.reduce((s, r) => s + r.outcomes, 0);
  console.log(`${outcomes.toLocaleString()} outcomes evaluated in ${secs.toFixed(1)}s on ${threads} threads (${(outcomes / secs / 1e6).toFixed(0)}M/s)\n`);
  const patHi = HI_CATEGORIES.map((_, c) => results.reduce((s, r) => s + r.patHi[c], 0));
  const patLo = LO_BINS.map((_, c) => results.reduce((s, r) => s + r.patLo[c], 0));
  console.log('Dealt-hand frequencies (out of 2,598,960):');
  HI_CATEGORIES.forEach((name, c) => console.log(`  high  ${name.padEnd(18)} ${patHi[c].toLocaleString().padStart(10)}`));
  LO_BINS.forEach((name, c) => console.log(`  low   ${name.padEnd(18)} ${patLo[c].toLocaleString().padStart(10)}`));
} else {
  const { codes, mult } = workerData;
  const deckKey = new Uint32Array(47);
  const deckSuit = new Uint8Array(47);
  const hi = new Uint32Array(HI_CATEGORIES.length);
  const lo = new Uint32Array(LO_BINS.length);
  const patHi = new Array(HI_CATEGORIES.length).fill(0);
  const patLo = new Array(LO_BINS.length).fill(0);
  let outcomes = 0;
  for (let h = 0; h < codes.length; h++) {
    const hand = decodeHand(codes[h]);
    let n = 0;
    for (let c = 0; c < 52; c++) {
      if (!hand.includes(c)) { deckKey[n] = CARD_KEY[c]; deckSuit[n] = CARD_SUIT[c]; n++; }
    }
    for (const mask of KEEP_MASKS) {
      let key = 0, suits = 0, d = 5;
      for (let i = 0; i < 5; i++) {
        if (mask & (1 << i)) { key += CARD_KEY[hand[i]]; suits |= CARD_SUIT[hand[i]]; d--; }
      }
      hi.fill(0); lo.fill(0);
      countDraws(key, suits, d, deckKey, deckSuit, 47, BIN_TABLE, hi, lo);
      for (let c = 0; c < hi.length; c++) outcomes += hi[c];
      if (d === 0) {
        for (let c = 0; c < hi.length; c++) patHi[c] += hi[c] * mult[h];
        for (let c = 0; c < lo.length; c++) patLo[c] += lo[c] * mult[h];
      }
    }
  }
  parentPort.postMessage({ outcomes, patHi, patLo });
}
