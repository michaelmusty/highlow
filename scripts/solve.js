// Find how "sensible" players draw and declare, for 2..7 players.
//
// For each table size we look for a self-consistent population: everyone folds or pays
// to draw, picks the draw, then folds or pays to show down, and declares, so as to maximise their own expected profit
// against opponents who do the same. Found by fictitious play: best-respond to the average of all previous
// best responses. See src/model.js for the simplifications.
//
// Usage: node scripts/solve.js [iterations=14] [cost1=3] [cost2=6] [name=full] [players...=2..7]
// Writes data/<name>/population.bin, bydraw.bin and model.json, and strategy-N.bin.
// With iterations=0 it keeps the existing population and only refreshes the other outputs.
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
  const iterations = Number(process.argv[2] ?? 14);
  const cost1 = Number(process.argv[3] || 3);
  const cost2 = Number(process.argv[4] || 6);
  const out = `data/${process.argv[5] || 'full'}`;
  const sizes = process.argv.slice(6).map(Number);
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

  fs.mkdirSync(out, { recursive: true });
  const summary = { ante: 1, cost1, cost2, players: {} };
  const popOut = new Float32Array(6 * 2 * NUM_CLASSES);
  if (fs.existsSync(`${out}/population.bin`)) {
    popOut.set(new Float32Array(fs.readFileSync(`${out}/population.bin`).buffer.slice(0, popOut.byteLength)));
  }
  // bydraw.bin layout: for N = 2..7, for cards drawn d = 0..3: cH then cL.
  const byDraw = new Float32Array(6 * 8 * NUM_CLASSES);
  if (fs.existsSync(`${out}/bydraw.bin`)) {
    byDraw.set(new Float32Array(fs.readFileSync(`${out}/bydraw.bin`).buffer.slice(0, byDraw.byteLength)));
  }
  if (fs.existsSync(`${out}/model.json`)) {
    const old = JSON.parse(fs.readFileSync(`${out}/model.json`));
    if (old.cost1 === cost1 && old.cost2 === cost2) Object.assign(summary.players, old.players);
  }

  for (const N of sizes) {
    const k = N - 1;
    let cH = new Float64Array(NUM_CLASSES), cL = new Float64Array(NUM_CLASSES);
    pats.forEach((p, i) => {
      if (cdfH[p.hi] >= cdfL[p.lo]) cH[p.hi] += mult[i] / DEALS; else cL[p.lo] += mult[i] / DEALS;
    });
    console.log(`\n${N} players, $${cost1} to draw, $${cost2} to show down`);
    let last, foldPre = 0;
    if (iterations === 0) {
      const o = (N - 2) * 2 * NUM_CLASSES;
      cH = Float64Array.from(popOut.subarray(o, o + NUM_CLASSES));
      cL = Float64Array.from(popOut.subarray(o + NUM_CLASSES, o + 2 * NUM_CLASSES));
      foldPre = summary.players[N].foldPre;
    }
    for (let it = 1; it <= iterations + 1; it++) {
      const final = it > iterations;
      const t0 = Date.now();
      const res = await ask({ cH, cL, players: N, opts: { cost1, cost2, foldPre } });
      const sum = (f) => res.reduce((s, r) => s + f(r), 0);
      const ev = sum((r) => r.ev);
      const changed = sum((r) => r.changed);
      last = { res, ev };
      const stay = sum((r) => r.stay);
      last.stay = stay;
      const show = sum((r) => r.declW[0] + r.declW[1] + r.declW[2]);
      // Money is conserved, so average profit should come out near the $1 ante.
      console.log(`  ${final ? 'final' : 'iter ' + String(it).padStart(2)}: draw ${(stay * 100).toFixed(1)}%, show down ${(show * 100).toFixed(1)}%, mean profit $${ev.toFixed(3)}, decision changed for ${(changed * 100).toFixed(2)}% of deals, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      if (final) break;
      // Fictitious play: average the best responses seen so far.
      const brH = new Float64Array(NUM_CLASSES), brL = new Float64Array(NUM_CLASSES);
      for (const r of res) for (let j = 0; j < 4 * NUM_CLASSES; j++) { brH[j % NUM_CLASSES] += r.brH[j]; brL[j % NUM_CLASSES] += r.brL[j]; }
      const step = 2 / (it + 1); // weight recent rounds more, so the starting guess fades fast
      foldPre += step * (1 - stay - foldPre);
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
    fs.writeFileSync(`${out}/strategy-${N}.bin`, best);
    const agg = (name, len) => Array.from({ length: len }, (_, i) => +res.reduce((s, r) => s + r[name][i], 0).toFixed(5));
    // Split the population by how many cards were drawn. The split comes from the last
    // best response, rescaled so that it adds up exactly to the averaged population.
    const drawW = agg('drawW', 4);
    const drawTotal = drawW.reduce((x, y) => x + y, 0) || 1;
    const pDraw = drawW.map((x) => (x / drawTotal) * (1 - foldPre));
    const offD = (N - 2) * 8 * NUM_CLASSES;
    [[cH, 'brH', 0], [cL, 'brL', 1]].forEach(([c, name, side]) => {
      for (let i = 0; i < NUM_CLASSES; i++) {
        const parts = [0, 1, 2, 3].map((d) => res.reduce((s, r) => s + r[name][d * NUM_CLASSES + i], 0));
        const tot = parts.reduce((x, y) => x + y, 0);
        for (let d = 0; d < 4; d++) {
          byDraw[offD + (d * 2 + side) * NUM_CLASSES + i] = c[i] * (tot > 0 ? parts[d] / tot : drawW[d] / drawTotal);
        }
      }
    });
    summary.players[N] = {
      ...(iterations === 0 ? summary.players[N] : { iterations }),
      pDraw: pDraw.map((x) => +x.toFixed(5)), // opponents' chance of drawing 0, 1, 2, 3 (model input)
      foldPre: +foldPre.toFixed(5), // opponents' chance of folding before the draw (model input)
      stay: +last.stay.toFixed(5), // chance a dealt hand pays to draw
      showdown: +(cH.reduce((x, y) => x + y, 0) + cL.reduce((x, y) => x + y, 0)).toFixed(5), // chance a dealt hand reaches showdown (average over rounds)
      drawShare: agg('drawW', 4), // chance a dealt hand stays and draws 0, 1, 2, 3
      declareShare: agg('declW', 4), // chance a dealt hand declares high, low, both, or folds after drawing
    };
    const P = summary.players[N];
    console.log(`  draws 0/1/2/3: ${P.drawShare.map((x) => (x * 100).toFixed(1) + '%').join(' ')}   declares high/low/both/fold: ${P.declareShare.map((x) => (x * 100).toFixed(1) + '%').join(' ')}`);
    fs.writeFileSync(`${out}/population.bin`, Buffer.from(popOut.buffer));
    fs.writeFileSync(`${out}/bydraw.bin`, Buffer.from(byDraw.buffer));
    fs.writeFileSync(`${out}/model.json`, JSON.stringify(summary, null, 2) + '\n');
  }
  workers.forEach((w) => w.terminate());
} else {
  const { codes, mult } = workerData;
  const hands = codes.map(decodeHand);
  const deckKey = new Uint32Array(47), deckSuit = new Uint8Array(47);
  const prev = new Uint8Array(hands.length);
  parentPort.on('message', ({ cH, cL, players, opts }) => {
    const T = buildTables(cH, cL, players, opts);
    const cost = opts.cost1;
    // Best-response population, split by cards drawn: index d * NUM_CLASSES + strength.
    const brH = new Float64Array(4 * NUM_CLASSES), brL = new Float64Array(4 * NUM_CLASSES);
    const best = new Uint8Array(hands.length);
    const drawW = [0, 0, 0, 0], declW = [0, 0, 0, 0];
    let ev = 0, changed = 0, stay = 0;
    for (let i = 0; i < hands.length; i++) {
      const hand = hands[i];
      let n = 0;
      for (let c = 0; c < 52; c++) {
        if (!hand.includes(c)) { deckKey[n] = CARD_KEY[c]; deckSuit[n] = CARD_SUIT[c]; n++; }
      }
      let bestEv = -Infinity, bestMask = 0, bKey = 0, bSuits = 0, bD = 0;
      for (const mask of KEEP_MASKS) {
        let key = 0, suits = 0, d = 5;
        for (let j = 0; j < 5; j++) {
          if (mask & (1 << j)) { key += CARD_KEY[hand[j]]; suits |= CARD_SUIT[hand[j]]; d--; }
        }
        const v = sumDrawValues(key, suits, d, deckKey, deckSuit, 47, T) / DRAW_TOTALS[d] - cost;
        if (v > bestEv + 1e-12) { bestEv = v; bestMask = mask; bKey = key; bSuits = suits; bD = d; }
      }
      const w = mult[i] / DEALS;
      if (bestEv <= 0) bestMask = 0; // fold
      if (bestMask !== prev[i]) changed += w;
      prev[i] = best[i] = bestMask;
      if (!bestMask) continue;
      ev += w * bestEv;
      stay += w;
      drawW[bD] += w;
      // Add this hand's final-hand distribution to the best-response population.
      const wo = w / DRAW_TOTALS[bD], base = bD * NUM_CLASSES;
      forEachDraw(bKey, bSuits, bD, deckKey, deckSuit, 47, (packed) => {
        const h = packed & 0xffff, l = packed >>> 16;
        const v = handValue(packed, T) + T.cost2;
        if (v <= T.cost2) declW[3] += wo; // folds after the draw
        else if (v === T.vH[h]) { brH[base + h] += wo; declW[0] += wo; }
        else if (v === T.vL[l]) { brL[base + l] += wo; declW[1] += wo; }
        else { brH[base + h] += wo; brL[base + l] += wo; declW[2] += wo; }
      });
    }
    parentPort.postMessage({ ev, changed, stay, brH, brL, best, drawW, declW });
  });
}
