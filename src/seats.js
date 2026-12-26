// Seat-order model: players draw in turn and react to what they have seen.
//
// The hand is played as:
//   1. everyone antes, then each player folds or pays cost1 (decided on their own cards and seat);
//   2. the players who stayed draw in seat order, the dealer last, each seeing how many
//      stayed and how many cards each earlier player drew;
//   3. everyone has now seen every draw; each player folds or pays cost2 and declares.
//
// What a player knows:
//   when drawing, a "situation" = how many earlier players stood pat / drew 1 / 2 / 3
//       (not in which order), and how many players are still to draw after us;
//   when declaring, the whole "sequence" of draws in order, and our place in it.
// An opponent is described by the hands shown down by players in their "state": how many
// players stayed, their place in the order, how many cards they drew, and how many of
// the others stood pat / drew 1 / 2 / 3. Opponents remain independent of one another and
// of the hero's cards, as in src/model.js.
import { TABLE, NUM_CLASSES } from './engine.js';

const NC = NUM_CLASSES;

// A finished hand is identified by its high strength; this gives its low strength.
export const LO_OF = new Uint16Array(NC);
for (let i = 0; i < TABLE.length; i++) if (TABLE[i]) LO_OF[TABLE[i] & 0xffff] = TABLE[i] >>> 16;

// A multiset of draws is four counts (pat, drew 1, drew 2, drew 3) packed base 8.
const UNIT = [1, 8, 64, 512];
export const msCode = (c) => c[0] + 8 * c[1] + 64 * c[2] + 512 * c[3];
export const msCounts = (code) => [code & 7, (code >> 3) & 7, (code >> 6) & 7, (code >> 9) & 7];

// Index every situation and state at a table of N players.
export function layout(N) {
  const sets = [];
  for (let size = 0; size < N; size++) {
    for (let a = 0; a <= size; a++) for (let b = 0; a + b <= size; b++) for (let c = 0; a + b + c <= size; c++) {
      sets.push({ code: msCode([a, b, c, size - a - b - c]), size });
    }
  }
  const sits = [], sitIndex = new Map(), states = [], stateIndex = new Map();
  for (const { code, size } of sets) {
    for (let m = 0; size + m < N; m++) { sitIndex.set(code * 8 + m, sits.length); sits.push({ code, e: size, m }); }
    const n = size + 1; // players who stayed
    for (let p = 0; p < n; p++) for (let d = 0; d < 4; d++) {
      stateIndex.set(((code * 8 + n) * 8 + p) * 4 + d, states.length);
      states.push({ code, n, p, d });
    }
  }
  // Sequences of n draws are numbered in base 4; a (sequence, place) pair gets a "seat id".
  const seqOffset = [0, 0];
  for (let n = 1; n < N; n++) seqOffset.push(seqOffset[n] + n * 4 ** n);
  return { N, sits, sitIndex, states, stateIndex, seqOffset, seqTotal: seqOffset[N] + N * 4 ** N };
}
export const sitOf = (L, earlier, later) => L.sitIndex.get(msCode(earlier) * 8 + later);
// `draws` lists the cards drawn by each player who stayed, in order; `p` is our place in it.
export function seqId(L, draws, p) {
  let x = 0;
  for (let i = 0; i < draws.length; i++) x = x * 4 + draws[i];
  return L.seqOffset[draws.length] + x * draws.length + p;
}

// An empty population. c[state][side][strength] and Z[state] are weights per dealt hand
// (Z counts everyone who reaches the state, c those who then show down each way);
// drawW[situation][d] is the weight of drawing d cards there; pStay[seat] the chance of staying.
export function emptyPopulation(L) {
  return {
    c: new Float64Array(L.states.length * 2 * NC), Z: new Float64Array(L.states.length),
    drawW: new Float64Array(L.sits.length * 4), pStay: new Float64Array(L.N),
  };
}

// `prior` describes players before anything is known about seats: cond[d][side] = hands
// shown down by a player who drew d cards (chance per such player), pDraw[d] = chance a
// player who stays draws d. It fills in for states and situations that never come up.
export function priorFromBlind(byDraw, meta, N) {
  const { pDraw, foldPre } = meta.players[N];
  const off = (N - 2) * 8 * NC;
  const cond = [0, 1, 2, 3].map((d) => [0, 1].map((side) => {
    const out = new Float64Array(NC);
    const scale = pDraw[d] > 1e-9 ? 1 / pDraw[d] : 0;
    for (let i = 0; i < NC; i++) out[i] = byDraw[off + (d * 2 + side) * NC + i] * scale;
    return out;
  }));
  return { cond, pDraw: pDraw.map((p) => p / (1 - foldPre)), pStay: 1 - foldPre };
}

const KAPPA = 1e-7; // weight of the fallback, against weights that are chances per dealt hand

// Chance of drawing 0..3 cards in each situation: Float64Array [situation * 4 + d].
export function drawChances(pop, prior, L) {
  const S = L.sits.length, out = new Float64Array(S * 4);
  const marg = [0, 0, 0, 0];
  for (let i = 0; i < S * 4; i++) marg[i & 3] += pop.drawW[i];
  const margTot = marg.reduce((x, y) => x + y, 0);
  const fall = marg.map((x, d) => (x + KAPPA * prior.pDraw[d]) / (margTot + KAPPA));
  for (let s = 0; s < S; s++) {
    let tot = 0;
    for (let d = 0; d < 4; d++) tot += pop.drawW[s * 4 + d];
    for (let d = 0; d < 4; d++) out[s * 4 + d] = (pop.drawW[s * 4 + d] + KAPPA * fall[d]) / (tot + KAPPA);
  }
  return out;
}

// Hands shown down by a player in each state, as chances per player in that state:
// Float64Array [(state * 2 + side) * NC + strength].
export function showdownChances(pop, prior, L) {
  const nS = L.states.length, out = new Float64Array(nS * 2 * NC);
  const margC = [0, 1, 2, 3].map(() => new Float64Array(2 * NC)), margZ = [0, 0, 0, 0];
  L.states.forEach((st, i) => {
    margZ[st.d] += pop.Z[i];
    const m = margC[st.d], o = i * 2 * NC;
    for (let j = 0; j < 2 * NC; j++) m[j] += pop.c[o + j];
  });
  for (let d = 0; d < 4; d++) {
    const m = margC[d];
    for (let j = 0; j < 2 * NC; j++) m[j] = (m[j] + KAPPA * prior.cond[d][j < NC ? 0 : 1][j % NC]) / (margZ[d] + KAPPA);
  }
  L.states.forEach((st, i) => {
    const m = margC[st.d], o = i * 2 * NC, z = pop.Z[i] + KAPPA;
    for (let j = 0; j < 2 * NC; j++) out[o + j] = (pop.c[o + j] + KAPPA * m[j]) / z;
  });
  return out;
}

// Four-point Gauss-Legendre on [0, 1]: exact for the degree-6 polynomials that arise
// with up to six opponents.
const GX = [0.06943184420297371, 0.33000947820757187, 0.6699905217924281, 0.9305681557970263];
const GW = [0.17392742256872692, 0.32607257743127307, 0.32607257743127307, 0.17392742256872692];

// Visit every sequence of draws: fn(q, n, pre, weight) where q[0..n-1] are the draws in
// order, pre[i] is the chance of the first i of them (given n players stayed), and
// weight[p] is the chance of the rest of the sequence as seen by the player in place p
// when they draw: the order of the earlier draws given their counts, times the later draws.
export function forEachSequence(L, pDraw, fn) {
  const { N } = L;
  const q = new Array(N).fill(0), pre = new Array(N + 1).fill(0), codes = new Array(N + 1).fill(0);
  const weight = new Array(N).fill(0);
  for (let n = 1; n <= N; n++) {
    // Chance of each multiset of earlier draws, summed over orders.
    const reach = new Map();
    const walk = (i, final) => {
      if (!final) reach.set(codes[i] * 8 + i, (reach.get(codes[i] * 8 + i) || 0) + pre[i]);
      if (i === n) {
        if (final) {
          for (let p = 0; p < n; p++) {
            const r = reach.get(codes[p] * 8 + p);
            weight[p] = r > 0 && pre[p + 1] > 0 ? (pre[p] / r) * (pre[n] / pre[p + 1]) : 0;
          }
          fn(q, n, pre, weight);
        }
        return;
      }
      const s = L.sitIndex.get(codes[i] * 8 + (n - 1 - i));
      for (let t = 0; t < 4; t++) {
        q[i] = t; pre[i + 1] = pre[i] * pDraw[s * 4 + t]; codes[i + 1] = codes[i] + UNIT[t];
        walk(i + 1, final);
      }
    };
    pre[0] = 1; codes[0] = 0;
    walk(0, false);
    walk(0, true);
  }
}

// The state of the player in place p of a sequence of n draws.
export function stateIn(L, q, n, p) {
  let code = 0;
  for (let j = 0; j < n; j++) if (j !== p) code += UNIT[q[j]];
  return L.stateIndex.get(((code * 8 + n) * 8 + p) * 4 + q[p]);
}
// The drawing situation of the player in place p of a sequence of n draws.
export function situationIn(L, q, n, p) {
  let code = 0;
  for (let j = 0; j < p; j++) code += UNIT[q[j]];
  return L.sitIndex.get(code * 8 + (n - 1 - p));
}

// Per state and side: the chance of showing down that way at all, and the chance of
// neither beating nor tying each strength.
export function fieldSummary(chances, L) {
  const n2 = L.states.length * 2;
  const tot = new Float64Array(n2), notBetter = new Float32Array(n2 * NC);
  for (let i = 0; i < n2; i++) {
    const o = i * NC;
    let t = 0;
    for (let j = 0; j < NC; j++) t += chances[o + j];
    tot[i] = t;
    let below = 0;
    for (let j = 0; j < NC; j++) { notBetter[o + j] = 1 - (t - below); below += chances[o + j]; }
  }
  return { tot, notBetter };
}

// Value of every finished hand for the player in place p of a sequence, once all the
// draws are known: value[strength] = profit from the better of folding (0) or paying
// cost2 and declaring the best way; declare[strength] = 0 high, 1 low, 2 both, 3 fold.
// With temp > 0 (dollars) the choice between folding and showing down is gradual: a hand
// worth x shows down with chance 1 / (1 + exp(-x / temp)), stored in show[] as 0..255,
// and declare[] then always holds the best way to declare.
// `value`, `declare` and `show` are filled in place.
const vSide = [new Float64Array(NC), new Float64Array(NC)];
export function sequenceValue(chances, summary, L, { cost1, cost2, ante = 1 }, q, n, p, value, declare, show, temp = 0) {
  const { tot, notBetter } = summary;
  const G = n - 1;
  const g = [], lost = [];
  for (let j = 0; j < n; j++) {
    if (j === p) continue;
    const st = stateIn(L, q, n, j);
    g.push(st);
    lost.push(cost2 * Math.max(0, 1 - tot[st * 2] - tot[st * 2 + 1]));
  }
  const pot = L.N * ante + n * (cost1 + cost2); // if everyone still in shows down
  const base = new Float64Array(G + 1), left = new Float64Array(G + 2);
  for (let side = 0; side < 2; side++) {
    const v = vSide[side];
    for (let i = 0; i < NC; i++) {
      let sum = 0;
      for (let shift = 0; shift < 2; shift++) {
        for (let x = 0; x < 4; x++) {
          left[0] = 1;
          for (let j = 0; j < G; j++) {
            const o = (g[j] * 2 + side) * NC + i;
            let a = notBetter[o] - shift * tot[g[j] * 2 + 1 - side];
            if (a < 0) a = 0;
            base[j] = a + chances[o] * GX[x];
            left[j + 1] = left[j] * base[j];
          }
          let term = pot * left[G];
          // An opponent who folds takes their cost2 out of the pot, and cannot beat us.
          let right = 1;
          for (let j = G - 1; j >= 0; j--) { term -= lost[j] * left[j] * right; right *= base[j]; }
          sum += 0.5 * GW[x] * term;
        }
      }
      v[i] = sum;
    }
  }
  for (let h = 0; h < NC; h++) {
    const l = LO_OF[h];
    let best = vSide[0][h], dec = 0;
    if (vSide[1][l] > best) { best = vSide[1][l]; dec = 1; }
    // Both ways: every opponent must beat or tie us on neither side.
    let prod = 1, ok = true;
    for (let j = 0; j < G; j++) {
      const s = notBetter[g[j] * 2 * NC + h] + notBetter[(g[j] * 2 + 1) * NC + l] - 1;
      if (s <= 0) { ok = false; break; }
      base[j] = s; prod *= s;
    }
    if (ok) {
      let b = pot * prod;
      for (let j = 0; j < G; j++) b -= lost[j] * (prod / base[j]);
      if (b > best) { best = b; dec = 2; }
    }
    const x = best - cost2;
    if (temp > 0) {
      const ps = 1 / (1 + Math.exp(-x / temp));
      value[h] = ps * x; declare[h] = dec; show[h] = Math.round(ps * 255);
    } else if (x > 0) { value[h] = x; declare[h] = dec; show[h] = 255; } else { value[h] = 0; declare[h] = 3; show[h] = 0; }
  }
}

// Everything the draw decision needs:
//   W[(d * NC + strength) * S + situation] = value of a finished hand at the moment of
//       drawing d cards, before the later players act;
//   declare / show[seat id * NC + strength] = what to do once every draw is known.
export function drawValues(chances, L, meta, pDraw, temp = 0) {
  const S = L.sits.length;
  const acc = new Float64Array(4 * NC * S);
  const declare = new Uint8Array(L.seqTotal * NC), show = new Uint8Array(L.seqTotal * NC);
  const summary = fieldSummary(chances, L);
  const value = new Float64Array(NC);
  forEachSequence(L, pDraw, (q, n, pre, weight) => {
    for (let p = 0; p < n; p++) {
      const id = seqId(L, q.slice(0, n), p);
      sequenceValue(chances, summary, L, meta, q, n, p, value,
        declare.subarray(id * NC, (id + 1) * NC), show.subarray(id * NC, (id + 1) * NC), temp);
      const w = weight[p];
      if (!(w > 0)) continue;
      const s = situationIn(L, q, n, p), o = q[p] * NC;
      for (let h = 0; h < NC; h++) acc[(o + h) * S + s] += w * value[h];
    }
  });
  return { W: Float32Array.from(acc), declare, show };
}

// Chance of each situation for a player in each seat, given that they stay:
// Float64Array [seat * S + situation]. Seat 0 draws first; seat N - 1 is the dealer.
export function situationChances(L, pStay, pDraw) {
  const { N } = L, S = L.sits.length, out = new Float64Array(N * S);
  // Number who stay among a set of seats.
  const countDist = (seats) => {
    let dist = [1];
    for (const j of seats) {
      const next = new Array(dist.length + 1).fill(0);
      dist.forEach((p, n) => { next[n] += p * (1 - pStay[j]); next[n + 1] += p * pStay[j]; });
      dist = next;
    }
    return dist;
  };
  // Draws of the e players ahead of us when m more follow us.
  const earlier = (e, m) => {
    let cur = new Map([[0, 1]]);
    for (let i = 0; i < e; i++) {
      const next = new Map();
      for (const [c, p] of cur) {
        const s = L.sitIndex.get(c * 8 + (e + m - i)); // the rest of the earlier players, us, and the m after us
        for (let t = 0; t < 4; t++) {
          const q = p * pDraw[s * 4 + t];
          if (q > 0) next.set(c + UNIT[t], (next.get(c + UNIT[t]) || 0) + q);
        }
      }
      cur = next;
    }
    return cur;
  };
  for (let seat = 0; seat < N; seat++) {
    const before = countDist(Array.from({ length: seat }, (_, j) => j));
    const after = countDist(Array.from({ length: N - 1 - seat }, (_, j) => seat + 1 + j));
    before.forEach((pe, e) => after.forEach((pm, m) => {
      for (const [c, p] of earlier(e, m)) out[seat * S + L.sitIndex.get(c * 8 + m)] += pe * pm * p;
    }));
  }
  return out;
}
