// Play out complete hands with real cards and report what each seat wins.
//
// Unlike the solver, this deals every player from one deck, so it checks the solver's
// shortcuts (independent opponents, no card removal) and can measure what happens when
// players react to the draws they have seen.
//
// Usage: node scripts/simulate.js [name=full] [players=4] [hands=400000] [mode=blind] [seed=1]
//   mode blind:    everyone plays the solved strategy and ignores other players' draws
//        informed: everyone uses what they have seen (earlier draws when drawing, all
//                  draws when declaring) but assumes the others play blind, as the app does
//        seats:    everyone plays the seat-order strategy from scripts/solve-seats.js
//   or one of those per seat, first to draw first and dealer last: blind,blind,informed
// Needs data/<name>/strategy-N.bin (scripts/solve.js) and, for seats, seats-N-*.bin.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import { CARD_KEY, CARD_SUIT, KEEP_MASKS, TABLE, NUM_CLASSES as NC } from '../src/engine.js';
import {
  tablesFromPopulation, buildFieldTables, forEachDraw, handValue, declareOf, DRAW_TOTALS,
} from '../src/model.js';
import { settle, makeRng } from '../src/game.js';
import { layout, sitOf, seqId } from '../src/seats.js';
import { canonicalHands, suitPerms } from './canonical.js';

const DREW = ['pat', 'draw1', 'draw2', 'draw3'];

if (isMainThread) {
  const name = process.argv[2] || 'full';
  const N = Number(process.argv[3] || 4);
  const hands = Number(process.argv[4] || 400000);
  const mode = process.argv[5] || 'blind';
  const seed = Number(process.argv[6] || 1);
  const { codes } = canonicalHands();
  const threads = os.availableParallelism();
  const per = Math.ceil(hands / threads);
  const results = await Promise.all(Array.from({ length: threads }, (_, w) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { name, N, hands: per, mode, seed: seed * 1000 + w, codes },
    });
    worker.once('message', (m) => { resolve(m); worker.terminate(); });
    worker.once('error', reject);
  })));
  const total = results.reduce((a, r) => {
    for (const key of Object.keys(r)) {
      if (Array.isArray(r[key])) a[key] = r[key].map((x, i) => x + (a[key]?.[i] || 0));
      else a[key] = r[key] + (a[key] || 0);
    }
    return a;
  }, {});
  const n = total.hands;
  const money = (x) => (x < 0 ? '-' : '+') + '$' + Math.abs(x).toFixed(3);
  const pct = (x) => (x * 100).toFixed(1) + '%';
  console.log(`${name} betting, ${N} players, ${n} hands, mode ${mode}`);
  console.log('seat (last = dealer)   stays   shows   profit/hand   +/-     predicted when staying   actual when staying   +/-');
  for (let s = 0; s < N; s++) {
    const mean = total.profit[s] / n;
    const se = Math.sqrt((total.profitSq[s] / n - mean * mean) / n);
    const st = total.stays[s];
    let line = `  ${String(s + 1).padEnd(20)} ${pct(st / n).padStart(6)}  ${pct(total.shows[s] / n).padStart(6)}   ${money(mean).padStart(9)}   ${se.toFixed(3)}`;
    if (total.predN[s]) {
      const m = total.predN[s];
      const d = total.diff[s] / m;
      const dse = Math.sqrt((total.diffSq[s] / m - d * d) / m);
      line += `   ${money(total.pred[s] / m).padStart(12)}             ${money(total.pred[s] / m + d).padStart(9)}          ${dse.toFixed(3)}`;
    }
    console.log(line);
  }
  const all = total.profit.reduce((x, y) => x + y, 0) / n / N;
  console.log(`  mean profit per player per hand ${money(all)} (ante is $1; the gap is pots nobody claimed: ${pct(total.orphan / n)} of hands)`);
  const dr = total.drawW.reduce((x, y) => x + y, 0);
  console.log(`  draws 0/1/2/3 among those who stay: ${total.drawW.map((x) => pct(x / dr)).join(' ')}`);
  const de = total.declW.reduce((x, y) => x + y, 0);
  console.log(`  after the draw, high/low/both/fold: ${total.declW.map((x) => pct(x / de)).join(' ')}`);
} else {
  const { name, N, hands, mode, seed, codes } = workerData;
  const dir = `data/${name}`;
  const meta = JSON.parse(fs.readFileSync(`${dir}/model.json`));
  const f32 = (file) => { const b = fs.readFileSync(`${dir}/${file}`); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
  const base = tablesFromPopulation(f32('population.bin'), N, meta);
  const byDraw = f32('bydraw.bin');
  const strategy = fs.readFileSync(`${dir}/strategy-${N}.bin`);
  const { cost1, cost2, ante = 1 } = meta;
  const index = new Map();
  codes.forEach((c, i) => index.set(c, i));
  const perms = suitPerms();
  const rng = makeRng(seed);
  const kinds = mode.includes(',') ? mode.split(',') : new Array(N).fill(mode);
  if (kinds.length !== N || kinds.some((k) => !['blind', 'informed', 'seats'].includes(k))) throw new Error(`bad mode ${mode}`);
  const informed = kinds.map((k) => k === 'informed'), seated = kinds.map((k) => k === 'seats');
  const L = layout(N), S = L.sits.length;
  let seatMasks, seatStay, seatDeclare;
  if (seated.includes(true)) {
    seatMasks = fs.readFileSync(`${dir}/seats-${N}-masks.bin`);
    seatStay = fs.readFileSync(`${dir}/seats-${N}-stay.bin`);
    seatDeclare = fs.readFileSync(`${dir}/seats-${N}-declare.bin`);
  }

  const cache = new Map();
  const fieldTables = (field) => {
    const key = [...field].sort().join();
    if (!cache.has(key)) cache.set(key, buildFieldTables(byDraw, N, meta, field));
    return cache.get(key);
  };

  // Strategies are stored per suit-canonical hand. Find a hand's index there, and the
  // order of its cards in the canonical hand.
  const t = [0, 0, 0, 0, 0];
  const canon = (hand) => {
    let best = Infinity, bestP = null;
    for (const p of perms) {
      for (let j = 0; j < 5; j++) t[j] = p[hand[j]];
      t.sort((x, y) => x - y);
      const code = (((t[0] * 52 + t[1]) * 52 + t[2]) * 52 + t[3]) * 52 + t[4];
      if (code < best) { best = code; bestP = p; }
    }
    return { idx: index.get(best), order: [0, 1, 2, 3, 4].sort((x, y) => bestP[hand[x]] - bestP[hand[y]]) };
  };
  // A stored keep-mask as a bit mask over the hand's own positions.
  const ownMask = (m, order) => {
    let mask = 0;
    for (let j = 0; j < 5; j++) if (m & (1 << j)) mask |= 1 << order[j];
    return mask;
  };

  const deckKey = new Uint32Array(47), deckSuit = new Uint8Array(47);
  const bestMaskFor = (hand, T) => {
    let n = 0;
    for (let c = 0; c < 52; c++) if (!hand.includes(c)) { deckKey[n] = CARD_KEY[c]; deckSuit[n] = CARD_SUIT[c]; n++; }
    let bestEv = -Infinity, bestMask = 0;
    for (const mask of KEEP_MASKS) {
      let key = 0, suits = 0, d = 5;
      for (let j = 0; j < 5; j++) if (mask & (1 << j)) { key += CARD_KEY[hand[j]]; suits |= CARD_SUIT[hand[j]]; d--; }
      let sum = 0;
      forEachDraw(key, suits, d, deckKey, deckSuit, 47, (packed) => { sum += handValue(packed, T); });
      const ev = sum / DRAW_TOTALS[d] - cost1;
      if (ev > bestEv + 1e-12) { bestEv = ev; bestMask = mask; }
    }
    return { mask: bestMask, ev: bestEv };
  };

  const zeros = () => new Array(N).fill(0);
  const out = {
    hands, profit: zeros(), profitSq: zeros(), stays: zeros(), shows: zeros(),
    pred: zeros(), predN: zeros(), diff: zeros(), diffSq: zeros(),
    drawW: [0, 0, 0, 0], declW: [0, 0, 0, 0], orphan: 0,
  };
  const deck = Uint8Array.from({ length: 52 }, (_, i) => i);
  const shuffle = (arr, from, to) => {
    for (let i = from; i < to - 1; i++) {
      const j = i + Math.floor(rng() * (to - i));
      const x = arr[i]; arr[i] = arr[j]; arr[j] = x;
    }
  };

  for (let g = 0; g < hands; g++) {
    shuffle(deck, 0, 52);
    let top = 5 * N;
    let muck = [];
    const hand = [], mask = [], drew = new Array(N).fill(-1), pred = new Array(N).fill(null), cn = [];
    for (let s = 0; s < N; s++) {
      hand.push(Array.from(deck.subarray(5 * s, 5 * s + 5)));
      cn.push(canon(hand[s]));
      // For seat-order players the mask is chosen at the draw; 31 just marks them as in.
      mask.push(seated[s] ? ((seatStay[cn[s].idx] >> s) & 1 ? 31 : 0) : ownMask(strategy[cn[s].idx], cn[s].order));
      if (!mask[s]) muck.push(...hand[s]);
    }
    // Draw counts of the other players who are in: [pat, drew 1, 2, 3] and how many are still to draw.
    const counts = (s) => {
      const c = [0, 0, 0, 0];
      let later = 0;
      for (let j = 0; j < N; j++) if (j !== s && mask[j]) { if (drew[j] >= 0) c[drew[j]]++; else later++; }
      return { c, later };
    };
    const seen = (s) => {
      const field = [];
      for (let j = 0; j < N; j++) if (j !== s) field.push(!mask[j] ? 'fold' : drew[j] >= 0 ? DREW[drew[j]] : 'in');
      return field;
    };
    // The draw, in seat order.
    const packed = new Array(N).fill(0);
    let pile = deck, end = 52;
    for (let s = 0; s < N; s++) {
      if (!mask[s]) continue;
      if (informed[s]) {
        const b = bestMaskFor(hand[s], fieldTables(seen(s)));
        mask[s] = b.mask; pred[s] = b.ev;
      } else if (seated[s]) {
        const { c, later } = counts(s);
        mask[s] = ownMask(seatMasks[cn[s].idx * S + sitOf(L, c, later)], cn[s].order);
      }
      let key = 0, suits = 0, d = 0;
      const gone = [];
      for (let j = 0; j < 5; j++) {
        let c = hand[s][j];
        if (!(mask[s] & (1 << j))) {
          gone.push(c);
          if (top >= end) { // deck ran out: shuffle the discards and folded hands
            pile = Uint8Array.from(muck); muck = []; top = 0; end = pile.length;
            shuffle(pile, 0, end);
          }
          c = pile[top++]; d++;
        }
        key += CARD_KEY[c]; suits |= CARD_SUIT[c];
      }
      muck.push(...gone);
      drew[s] = d;
      out.drawW[d]++;
      packed[s] = TABLE[key * 2 + ((suits & (suits - 1)) === 0 ? 1 : 0)];
    }
    // Declare (or fold), all at once.
    const order = [], place = new Array(N).fill(0);
    for (let s = 0; s < N; s++) if (mask[s]) { place[s] = order.length; order.push(drew[s]); }
    const entries = [], who = [];
    let pot = N * ante;
    for (let s = 0; s < N; s++) {
      if (!mask[s]) continue;
      out.stays[s]++;
      pot += cost1;
      const dcl = seated[s]
        ? seatDeclare[seqId(L, order, order.length && place[s]) * NC + (packed[s] & 0xffff)]
        : declareOf(packed[s], informed[s] ? fieldTables(seen(s)) : base);
      out.declW[dcl]++;
      if (dcl === 3) continue;
      out.shows[s]++;
      pot += cost2;
      entries.push({ hi: packed[s] & 0xffff, lo: packed[s] >>> 16, declare: dcl });
      who.push(s);
    }
    const won = settle(pot, entries);
    if (!entries.length) out.orphan++;
    const profit = new Array(N).fill(0);
    for (let s = 0; s < N; s++) if (mask[s]) profit[s] -= cost1;
    who.forEach((s, i) => { profit[s] += won[i] - cost2; });
    for (let s = 0; s < N; s++) {
      out.profit[s] += profit[s]; out.profitSq[s] += profit[s] * profit[s];
      if (pred[s] !== null) {
        const d = profit[s] - pred[s];
        out.pred[s] += pred[s]; out.predN[s]++; out.diff[s] += d; out.diffSq[s] += d * d;
      }
    }
  }
  parentPort.postMessage(out);
}
