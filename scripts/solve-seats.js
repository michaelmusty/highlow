// Solve the seat-order model (src/seats.js): players draw in turn, the dealer last, and
// everyone reacts to the draws they have seen.
//
// Same method as scripts/solve.js (fictitious play), starting from that script's result,
// so run solve.js first for the same betting.
//
// Usage: node scripts/solve-seats.js [iterations=12] [name=full] [players...=2..7]
// Writes data/<name>/seats-N.json plus seats-N-masks.bin (best keep-mask per starting
// hand and situation), seats-N-stay.bin (bit per seat: stay or fold), seats-N-declare.bin
// (declare per state and finished hand) and seats-N-population.bin.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import { CARD_KEY, CARD_SUIT, KEEP_MASKS, NUM_CLASSES as NC, TABLE } from '../src/engine.js';
import { DRAW_TOTALS, tablesFromPopulation, declareOf } from '../src/model.js';
import {
  LO_OF, layout, emptyPopulation, priorFromBlind, drawChances, showdownChances,
  drawValues, situationChances, forEachSequence, stateIn, situationIn,
} from '../src/seats.js';
import { canonicalHands, decodeHand } from './canonical.js';

const DEALS = 2598960;
const TEMP = Number(process.env.TEMP || 0.3), STEP = Number(process.env.STEP || 0.1);

if (isMainThread) {
  const iterations = Number(process.argv[2] ?? 12);
  const name = process.argv[3] || 'full';
  const sizes = process.argv.slice(4).map(Number);
  if (!sizes.length) sizes.push(2, 3, 4, 5, 6, 7);
  const dir = `data/${name}`;
  const meta = JSON.parse(fs.readFileSync(`${dir}/model.json`));
  const bd = fs.readFileSync(`${dir}/bydraw.bin`);
  const byDraw = new Float32Array(bd.buffer, bd.byteOffset, bd.byteLength / 4);
  const { codes, mult } = canonicalHands();
  const threads = os.availableParallelism();
  const slices = Array.from({ length: threads }, (_, w) => {
    const idx = [];
    for (let i = w; i < codes.length; i += threads) idx.push(i);
    return idx;
  });

  for (const N of sizes) {
    const L = layout(N), S = L.sits.length, nS = L.states.length;
    const prior = priorFromBlind(byDraw, meta, N);
    const pop = emptyPopulation(L);
    pop.pStay.fill(prior.pStay);
    // Round 0 is the strategy from solve.js, which ignores seats and draws.
    const blindMasks = fs.readFileSync(`${dir}/strategy-${N}.bin`);
    const pb = fs.readFileSync(`${dir}/population.bin`);
    const blindT = tablesFromPopulation(new Float32Array(pb.buffer, pb.byteOffset, pb.byteLength / 4), N, meta);
    const blindDeclare = Uint8Array.from({ length: NC }, (_, h) => declareOf(h | (LO_OF[h] << 16), blindT));
    const blindShow = blindDeclare.map((d) => (d === 3 ? 0 : 255));
    console.log(`\n${N} players, $${meta.cost1} to draw, $${meta.cost2} to show down: ${S} situations, ${nS} states, ${L.seqTotal} sequence places`);
    const workers = slices.map((idx) => new Worker(new URL(import.meta.url), {
      workerData: { codes: idx.map((i) => codes[i]), mult: idx.map((i) => mult[i]), forced: idx.map((i) => blindMasks[i]), N, S, cost1: meta.cost1 },
    }));
    const ask = (msg) => Promise.all(workers.map((w) => new Promise((resolve, reject) => {
      w.once('message', resolve);
      w.postMessage(msg);
    })));
    const shared = new SharedArrayBuffer(4 * NC * S * 4);
    const W = new Float32Array(shared);
    let last;
    for (let it = 0; it <= iterations + 1; it++) {
      const final = it > iterations;
      const t0 = Date.now();
      // Close decisions (stay or fold, show down or fold) are made gradually, as if the
      // values were off by about `temp` dollars. Without this the seats over-react to
      // each other from round to round. The final pass is all-or-nothing.
      const temp = final ? 0 : TEMP;
      const pDraw = drawChances(pop, prior, L);
      const sv = drawValues(showdownChances(pop, prior, L), L, meta, pDraw, temp);
      W.set(sv.W);
      const P = situationChances(L, pop.pStay, pDraw);
      const t1 = Date.now();
      // Every sixth round looks at all 26 draws; the others only at draws that were close to best.
      const res = await ask({ shared, P, forced: it === 0, temp, full: final || it % 6 === 0 });
      if (it === 0) for (let i = 0; i < sv.declare.length; i += NC) { sv.declare.set(blindDeclare, i); sv.show.set(blindShow, i); }
      const seat = (f) => Array.from({ length: N }, (_, s) => res.reduce((x, r) => x + r[f][s], 0));
      const stay = seat('stay'), profit = seat('profit');
      const changed = res.reduce((x, r) => x + r.changed, 0);
      console.log(`  ${final ? 'final' : 'iter ' + String(it).padStart(2)}: stay by seat ${stay.map((x) => (x * 100).toFixed(1)).join(' ')}%  profit by seat ${profit.map((x) => '$' + x.toFixed(3)).join(' ')}  total $${profit.reduce((x, y) => x + y, 0).toFixed(3)}  changed ${(changed * 100).toFixed(2)}%  ${((t1 - t0) / 1000).toFixed(1)}s + ${((Date.now() - t1) / 1000).toFixed(1)}s`);
      last = { res, sv, pDraw, stay, profit };
      if (final) break;
      // The best response's own population.
      const A = new Float64Array(4 * NC * S);
      for (const r of res) { const a = new Float64Array(r.A); for (let i = 0; i < A.length; i++) A[i] += a[i]; }
      const br = emptyPopulation(L);
      const totals = new Float64Array(S * 4);
      for (let d = 0; d < 4; d++) for (let h = 0; h < NC; h++) {
        const o = (d * NC + h) * S;
        for (let s = 0; s < S; s++) totals[s * 4 + d] += A[o + s];
      }
      // A is weighted by how often the other players bring each situation about. Divide
      // that out, so that what we average over rounds is each player's own strategy and
      // not a record of what their opponents were doing in that round.
      const scale = new Float64Array(S);
      for (let s = 0; s < S; s++) {
        let x = 0;
        for (let seat = 0; seat < N; seat++) x += P[seat * S + s] / N;
        scale[s] = x > 1e-12 ? 1 / x : 0;
      }
      for (let s = 0; s < S; s++) for (let d = 0; d < 4; d++) br.drawW[s * 4 + d] = totals[s * 4 + d] * scale[s];
      let id = 0;
      forEachSequence(L, pDraw, (q, n, pre, weight) => {
        for (let p = 0; p < n; p++, id++) {
          const s = situationIn(L, q, n, p), d = q[p], w = scale[s];
          if (!(w > 0) || !totals[s * 4 + d]) continue;
          const st = stateIn(L, q, n, p), o = st * 2 * NC;
          br.Z[st] += w * totals[s * 4 + d];
          for (let h = 0; h < NC; h++) {
            const a = A[(d * NC + h) * S + s];
            if (!a) continue;
            const dec = sv.declare[id * NC + h], x = w * a * sv.show[id * NC + h] / 255;
            if (dec === 0 || dec === 2) br.c[o + h] += x;
            if (dec === 1 || dec === 2) br.c[o + NC + LO_OF[h]] += x;
          }
        }
      });
      const step = it === 0 ? 1 : STEP * (it > iterations / 2 ? iterations / 2 / it : 1);
      for (const key of ['c', 'Z', 'drawW']) { const a = pop[key], b = br[key]; for (let i = 0; i < a.length; i++) a[i] += step * (b[i] - a[i]); }
      for (let s = 0; s < N; s++) pop.pStay[s] += step * (stay[s] - pop.pStay[s]);
    }
    workers.forEach((w) => w.terminate());

    const masks = new Uint8Array(codes.length * S), stayBits = new Uint8Array(codes.length);
    last.res.forEach((r, w) => slices[w].forEach((i, j) => {
      stayBits[i] = r.stayBits[j];
      masks.set(r.masks.subarray(j * S, (j + 1) * S), i * S);
    }));
    const pre = `${dir}/seats-${N}`;
    fs.writeFileSync(`${pre}-masks.bin`, masks);
    fs.writeFileSync(`${pre}-stay.bin`, stayBits);
    fs.writeFileSync(`${pre}-declare.bin`, last.sv.declare);
    fs.writeFileSync(`${pre}-population.bin`, Buffer.concat([pop.c, pop.Z, pop.drawW, pop.pStay].map((a) => Buffer.from(Float32Array.from(a).buffer))));
    const r5 = (a) => Array.from(a, (x) => +x.toFixed(5));
    fs.writeFileSync(`${pre}.json`, JSON.stringify({
      ante: meta.ante, cost1: meta.cost1, cost2: meta.cost2, players: N, iterations,
      pStay: r5(pop.pStay), stay: r5(last.stay), profit: r5(last.profit), pDraw: r5(last.pDraw),
    }) + '\n');
  }
} else {
  const { codes, mult, forced: forcedMasks, N, S, cost1 } = workerData;
  const hands = codes.map(decodeHand);
  const n = hands.length;
  const deckKey = new Uint32Array(47), deckSuit = new Uint8Array(47);
  const cnt = new Uint16Array(NC), touched = new Uint16Array(NC);
  const M = KEEP_MASKS.length;
  const entH = KEEP_MASKS.map(() => new Uint16Array(2048)), entC = KEEP_MASKS.map(() => new Float64Array(2048));
  const entN = new Int32Array(M), drawOf = new Uint8Array(M);
  const ev = new Float64Array(M * S), acc = new Float64Array(S);
  const best = new Float64Array(S), bestM = new Uint8Array(S), q = new Float64Array(S);
  const prev = new Uint8Array(n * S);
  const group = new Int32Array(S), seatV = new Float64Array(N);

  const cand = new Uint32Array(n).fill(0xffffffff);
  parentPort.on('message', ({ shared, P, forced, temp, full }) => {
    const W = new Float32Array(shared);
    const A = new Float64Array(4 * NC * S);
    const masks = new Uint8Array(n * S), stayBits = new Uint8Array(n);
    const stay = new Array(N).fill(0), profit = new Array(N).fill(0);
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const hand = hands[i];
      let dn = 0;
      for (let c = 0; c < 52; c++) {
        if (!hand.includes(c)) { deckKey[dn] = CARD_KEY[c]; deckSuit[dn] = CARD_SUIT[c]; dn++; }
      }
      for (let mi = 0; mi < M; mi++) {
        const mask = KEEP_MASKS[mi];
        if (!full && !(cand[i] & (1 << mi))) { entN[mi] = -1; continue; }
        let key = 0, suits = 0, d = 5;
        for (let j = 0; j < 5; j++) {
          if (mask & (1 << j)) { key += CARD_KEY[hand[j]]; suits |= CARD_SUIT[hand[j]]; d--; }
        }
        drawOf[mi] = d;
        // Tally the finished hands this draw can make.
        let nt = 0, h, m;
        if (d === 0) {
          touched[nt++] = h = TABLE[key * 2 + ((suits & (suits - 1)) === 0 ? 1 : 0)] & 0xffff; cnt[h] = 1;
        } else if (d === 1) {
          for (let a = 0; a < 47; a++) {
            m = suits | deckSuit[a];
            h = TABLE[(key + deckKey[a]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)] & 0xffff;
            if (cnt[h]++ === 0) touched[nt++] = h;
          }
        } else if (d === 2) {
          for (let a = 0; a < 46; a++) {
            const k1 = key + deckKey[a], m1 = suits | deckSuit[a];
            for (let b = a + 1; b < 47; b++) {
              m = m1 | deckSuit[b];
              h = TABLE[(k1 + deckKey[b]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)] & 0xffff;
              if (cnt[h]++ === 0) touched[nt++] = h;
            }
          }
        } else {
          for (let a = 0; a < 45; a++) {
            const k1 = key + deckKey[a], m1 = suits | deckSuit[a];
            for (let b = a + 1; b < 46; b++) {
              const k2 = k1 + deckKey[b], m2 = m1 | deckSuit[b];
              for (let c = b + 1; c < 47; c++) {
                m = m2 | deckSuit[c];
                h = TABLE[(k2 + deckKey[c]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)] & 0xffff;
                if (cnt[h]++ === 0) touched[nt++] = h;
              }
            }
          }
        }
        // Expected value of this draw in every situation at once.
        acc.fill(0);
        const eh = entH[mi], ec = entC[mi], inv = 1 / DRAW_TOTALS[d];
        for (let j = 0; j < nt; j++) {
          h = touched[j];
          const c = cnt[h] * inv;
          cnt[h] = 0;
          eh[j] = h; ec[j] = c;
          const o = (d * NC + h) * S;
          for (let s = 0; s < S; s++) acc[s] += c * W[o + s];
        }
        entN[mi] = nt;
        ev.set(acc, mi * S);
      }
      best.fill(-Infinity);
      for (let mi = 0; mi < M; mi++) {
        if (entN[mi] < 0) continue;
        const o = mi * S;
        for (let s = 0; s < S; s++) if (ev[o + s] > best[s] + 1e-9) { best[s] = ev[o + s]; bestM[s] = mi; }
      }
      if (full) {
        let keep = 0;
        for (let mi = 0; mi < M; mi++) {
          const o = mi * S;
          for (let s = 0; s < S; s++) if (ev[o + s] > best[s] - 1) { keep |= 1 << mi; break; }
        }
        cand[i] = keep;
      }
      if (forced) {
        const mi = Math.max(0, KEEP_MASKS.indexOf(forcedMasks[i]));
        for (let s = 0; s < S; s++) { best[s] = ev[mi * S + s]; bestM[s] = mi; }
      }
      // Stay or fold, seat by seat, then how often each situation comes up for this hand.
      const w = mult[i] / DEALS;
      q.fill(0);
      let bits = 0, any = false;
      // The stay-or-fold choice is made on the hand's value averaged over seats, the same
      // in every seat. Letting it differ by seat while everyone chooses at once turns it
      // into a game of chicken, where one seat plays everything and the others give way.
      let vAll = 0;
      for (let seat = 0; seat < N; seat++) {
        let v = -cost1;
        for (let s = 0; s < S; s++) v += P[seat * S + s] * best[s];
        seatV[seat] = v; vAll += v / N;
      }
      const ps = forced ? (forcedMasks[i] ? 1 : 0) : temp > 0 ? 1 / (1 + Math.exp(-vAll / temp)) : vAll > 0 ? 1 : 0;
      if (vAll > 0) bits = (1 << N) - 1;
      if (ps >= 1e-9) {
        any = true;
        for (let seat = 0; seat < N; seat++) {
          stay[seat] += w * ps; profit[seat] += w * ps * seatV[seat];
          for (let s = 0; s < S; s++) q[s] += ps * P[seat * S + s] / N;
        }
      }
      stayBits[i] = bits;
      for (let s = 0; s < S; s++) {
        const mask = KEEP_MASKS[bestM[s]];
        masks[i * S + s] = mask;
        if (mask !== prev[i * S + s]) { changed += w * q[s]; prev[i * S + s] = mask; }
      }
      if (!any) continue;
      // Add this hand's finished hands to the population, situation by situation.
      for (let mi = 0; mi < M; mi++) {
        let ng = 0;
        for (let s = 0; s < S; s++) if (bestM[s] === mi && q[s] > 0) group[ng++] = s;
        if (!ng) continue;
        const eh = entH[mi], ec = entC[mi], base = drawOf[mi] * NC;
        for (let j = 0; j < entN[mi]; j++) {
          const o = (base + eh[j]) * S, c = ec[j] * w;
          for (let x = 0; x < ng; x++) A[o + group[x]] += c * q[group[x]];
        }
      }
    }
    parentPort.postMessage({ A: A.buffer, masks, stayBits, stay, profit, changed }, [A.buffer]);
  });
}
