// Value model: pay to draw, then pay again to show down.
//
// Everyone antes. Each player either folds or pays `cost1` to draw. After the draw each
// remaining player either folds or pays `cost2` to declare and show down. Those two fixed
// prices stand in for the three betting rounds. Values are in dollars.
//
// A "population" describes one opponent:
//   foldPre = chance they fold before the draw
//   cH[h]   = chance they reach showdown contending for high with high-strength h
//   cL[l]   = chance they reach showdown contending for low with low-strength l
// Whatever is left over is the chance they draw and then fold.
// Opponents are treated as independent draws from the population (their cards are not
// removed from the hero's deck).
import { TABLE, NUM_CLASSES, CARD_KEY, CARD_SUIT } from './engine.js';

// Expected 1/(1+ties) * [nobody better], for k independent opponents, where each is
// "not better and not tied" with chance a and "tied" with chance t.
function shareVsField(a, t, k) {
  if (k === 0) return 1;
  if (a < 0) a = 0;
  if (t < 1e-12) return Math.pow(a, k);
  return (Math.pow(a + t, k + 1) - Math.pow(a, k + 1)) / ((k + 1) * t);
}

// Lookup tables for a hero at a table of `players`, facing opponents from the population.
// vH[h] / vL[l] = expected dollars collected at showdown by declaring that way (before
// subtracting the hero's own costs); aH / aL = chance one opponent neither beats nor ties
// us that way.
export function buildTables(cH, cL, players, { cost1, cost2, foldPre, ante = 1 }) {
  const k = players - 1;
  let totH = 0, totL = 0;
  for (let i = 0; i < NUM_CLASSES; i++) { totH += cH[i]; totL += cL[i]; }
  const foldPost = Math.max(0, 1 - foldPre - totH - totL);
  const full = cost1 + cost2;
  const pot0 = players * ante + full; // antes plus our own money
  // An opponent adds nothing if they fold before the draw, cost1 if they draw and fold,
  // and cost1 + cost2 if they show down. `lost` is what one opponent's folding removes
  // from the pot relative to showing down, weighted by how often each fold happens.
  const lost = full * foldPre + cost2 * foldPost;
  // Expected (win indicator * pot). Who stays is correlated with whether we win, hence
  // the k-1 term: a folded opponent cannot beat us.
  const dollars = (a, t) => (pot0 + k * full) * shareVsField(a, t, k) - k * lost * shareVsField(a, t, k - 1);
  const oneWay = (c, tot, otherTot) => {
    const v = new Float64Array(NUM_CLASSES), a = new Float64Array(NUM_CLASSES);
    let below = 0;
    for (let i = 0; i < NUM_CLASSES; i++) {
      a[i] = 1 - (tot - below);
      // Half the pot for winning our side; the other half too if nobody contends the other side.
      v[i] = 0.5 * dollars(a[i], c[i]) + 0.5 * dollars(a[i] - otherTot, c[i]);
      below += c[i];
    }
    return { v, a };
  };
  const H = oneWay(cH, totH, totL), L = oneWay(cL, totL, totH);
  return {
    k, cost1, cost2, vH: H.v, vL: L.v, aH: H.a, aL: L.a,
    bothA: pot0 + k * full, bothB: k * lost,
  };
}

// Profit from a finished hand, measured after the draw: the best of declaring high, low
// or both ways, less the cost of showing down; or zero for folding.
// Both ways must beat every contender on each side outright, and then takes the whole pot.
export function handValue(packed, T) {
  if (T.groups) return handValueField(packed, T);
  const h = packed & 0xffff, l = packed >>> 16;
  let best = T.vH[h] > T.vL[l] ? T.vH[h] : T.vL[l];
  const s = T.aH[h] + T.aL[l] - 1; // chance one opponent beats or ties us on neither side
  if (s > 0) {
    let b = T.bothA * s - T.bothB;
    for (let i = 1; i < T.k; i++) b *= s;
    if (b > best) best = b;
  }
  return best > T.cost2 ? best - T.cost2 : 0;
}
// 0 = high, 1 = low, 2 = both, 3 = fold after the draw.
export function declareOf(packed, T) {
  const h = packed & 0xffff, l = packed >>> 16;
  const v = handValue(packed, T);
  if (v <= 0) return 3;
  if (v === T.vH[h] - T.cost2) return 0;
  if (v === T.vL[l] - T.cost2) return 1;
  return 2;
}

// Visit every way to draw d cards (0..3): fn(packed strengths).
export function forEachDraw(key, suits, d, deckKey, deckSuit, n, fn) {
  const fl = (m) => ((m & (m - 1)) === 0 ? 1 : 0);
  if (d === 0) return fn(TABLE[key * 2 + fl(suits)]);
  for (let i = 0; i <= n - d; i++) {
    const k1 = key + deckKey[i], m1 = suits | deckSuit[i];
    if (d === 1) { fn(TABLE[k1 * 2 + fl(m1)]); continue; }
    for (let j = i + 1; j <= n - d + 1; j++) {
      const k2 = k1 + deckKey[j], m2 = m1 | deckSuit[j];
      if (d === 2) { fn(TABLE[k2 * 2 + fl(m2)]); continue; }
      for (let x = j + 1; x < n; x++) {
        fn(TABLE[(k2 + deckKey[x]) * 2 + fl(m2 | deckSuit[x])]);
      }
    }
  }
}

// Sum of handValue over every way to draw d cards (same arithmetic, inlined). This is the hot loop of the solver.
export function sumDrawValues(key, suits, d, deckKey, deckSuit, n, T) {
  const { vH, vL, aH, aL, k, bothA, bothB, cost2 } = T;
  let sum = 0, v, h, l, best, s, b, m;
  if (d === 0) return handValue(TABLE[key * 2 + ((suits & (suits - 1)) === 0 ? 1 : 0)], T);
  if (d === 1) {
    for (let i = 0; i < n; i++) {
      m = suits | deckSuit[i];
      v = TABLE[(key + deckKey[i]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)];
      h = v & 0xffff; l = v >>> 16;
      best = vH[h] > vL[l] ? vH[h] : vL[l];
      s = aH[h] + aL[l] - 1;
      if (s > 0) { b = bothA * s - bothB; for (let p = 1; p < k; p++) b *= s; if (b > best) best = b; }
      if (best > cost2) sum += best - cost2;
    }
    return sum;
  }
  if (d === 2) {
    for (let i = 0; i < n - 1; i++) {
      const k1 = key + deckKey[i], m1 = suits | deckSuit[i];
      for (let j = i + 1; j < n; j++) {
        m = m1 | deckSuit[j];
        v = TABLE[(k1 + deckKey[j]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)];
        h = v & 0xffff; l = v >>> 16;
        best = vH[h] > vL[l] ? vH[h] : vL[l];
        s = aH[h] + aL[l] - 1;
        if (s > 0) { b = bothA * s - bothB; for (let p = 1; p < k; p++) b *= s; if (b > best) best = b; }
        if (best > cost2) sum += best - cost2;
      }
    }
    return sum;
  }
  for (let i = 0; i < n - 2; i++) {
    const k1 = key + deckKey[i], m1 = suits | deckSuit[i];
    for (let j = i + 1; j < n - 1; j++) {
      const k2 = k1 + deckKey[j], m2 = m1 | deckSuit[j];
      for (let x = j + 1; x < n; x++) {
        m = m2 | deckSuit[x];
        v = TABLE[(k2 + deckKey[x]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)];
        h = v & 0xffff; l = v >>> 16;
        best = vH[h] > vL[l] ? vH[h] : vL[l];
        s = aH[h] + aL[l] - 1;
        if (s > 0) { b = bothA * s - bothB; for (let p = 1; p < k; p++) b *= s; if (b > best) best = b; }
        if (best > cost2) sum += best - cost2;
      }
    }
  }
  return sum;
}

export const DRAW_TOTALS = [1, 47, 1081, 16215];

// Value every draw option of one hand: expected profit in dollars from paying to draw
// (folding = 0, the ante is already gone), and how often the finished hand declares
// high / low / both or folds after the draw. Returns one entry per mask, in the order given.
export function valueOptions(hand, masks, T) {
  const deckKey = new Uint32Array(47), deckSuit = new Uint8Array(47);
  let n = 0;
  for (let c = 0; c < 52; c++) {
    if (!hand.includes(c)) { deckKey[n] = CARD_KEY[c]; deckSuit[n] = CARD_SUIT[c]; n++; }
  }
  return masks.map((mask) => {
    let key = 0, suits = 0, d = 5;
    for (let j = 0; j < 5; j++) {
      if (mask & (1 << j)) { key += CARD_KEY[hand[j]]; suits |= CARD_SUIT[hand[j]]; d--; }
    }
    const declare = [0, 0, 0, 0];
    let sum = 0;
    forEachDraw(key, suits, d, deckKey, deckSuit, 47, (packed) => {
      sum += handValue(packed, T);
      declare[declareOf(packed, T)]++;
    });
    return { mask, profit: sum / DRAW_TOTALS[d] - T.cost1, declare: declare.map((x) => x / DRAW_TOTALS[d]) };
  });
}

// population.bin layout: for N = 2..7 players, cH then cL, each NUM_CLASSES float32.
// `meta` is data/model.json.
export function tablesFromPopulation(float32, players, meta) {
  const off = (players - 2) * 2 * NUM_CLASSES;
  return buildTables(
    float32.subarray(off, off + NUM_CLASSES),
    float32.subarray(off + NUM_CLASSES, off + 2 * NUM_CLASSES),
    players,
    { cost1: meta.cost1, cost2: meta.cost2, ante: meta.ante, foldPre: meta.players[players].foldPre },
  );
}

// ---------------------------------------------------------------------------------------
// Opponents you know something about.
//
// What you have seen each opponent do. 'unknown' is an opponent before any action;
// 'in' has paid to draw but not drawn yet; the rest are self-explanatory.
export const SEEN = ['unknown', 'fold', 'in', 'pat', 'draw1', 'draw2', 'draw3'];

// Integral over x in [0,1] of the product of (a + t x)^n. With a = chance an opponent is
// neither better nor tied and t = chance they tie, this is the expected share
// 1/(1+ties) * [nobody better] for opponents who differ from one another.
function shareVsMixedField(factors) {
  let poly = [1];
  for (const [a0, t, n] of factors) {
    const a = a0 < 0 ? 0 : a0;
    for (let r = 0; r < n; r++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) { next[j] += poly[j] * a; next[j + 1] += poly[j] * t; }
      poly = next;
    }
  }
  let sum = 0;
  for (let j = 0; j < poly.length; j++) sum += poly[j] / (j + 1);
  return sum;
}

// Like buildTables, but each opponent is described by what you have seen them do.
// `byDraw` is data/<name>/bydraw.bin (for N = 2..7, for cards drawn d = 0..3: cH then cL),
// `meta` is model.json, and `field` lists one SEEN value per opponent.
// Opponents are assumed to play the solved strategy, which does not itself react to
// anyone's draw; only the hero uses the information.
export function buildFieldTables(byDraw, players, meta, field = []) {
  const { cost1, cost2, ante = 1 } = meta;
  const { foldPre, pDraw } = meta.players[players];
  const off = (players - 2) * 8 * NUM_CLASSES;
  const part = (d, side) => byDraw.subarray(off + (d * 2 + side) * NUM_CLASSES, off + (d * 2 + side + 1) * NUM_CLASSES);
  const full = cost1 + cost2;

  const counts = new Map();
  for (let i = 0; i < players - 1; i++) {
    const type = field[i] || 'unknown';
    if (type !== 'fold') counts.set(type, (counts.get(type) || 0) + 1);
  }
  const groups = [...counts].map(([type, n]) => {
    const drew = { pat: 0, draw1: 1, draw2: 2, draw3: 3 }[type];
    const ds = drew === undefined ? [0, 1, 2, 3] : [drew];
    // Condition on what we saw: divide by the chance of seeing it.
    const seen = type === 'unknown' ? 1 : type === 'in' ? 1 - foldPre : pDraw[drew];
    const scale = seen > 1e-9 ? 1 / seen : 0;
    const side = (sd) => {
      const c = new Float64Array(NUM_CLASSES), a = new Float64Array(NUM_CLASSES);
      let tot = 0;
      for (const d of ds) { const src = part(d, sd); for (let i = 0; i < NUM_CLASSES; i++) c[i] += src[i] * scale; }
      for (let i = 0; i < NUM_CLASSES; i++) tot += c[i];
      let below = 0;
      for (let i = 0; i < NUM_CLASSES; i++) { a[i] = 1 - (tot - below); below += c[i]; }
      return { c, a, tot };
    };
    const H = side(0), L = side(1);
    const gPre = type === 'unknown' ? foldPre : 0;
    const gPost = Math.max(0, 1 - gPre - H.tot - L.tot);
    return { type, n, H, L, aH: H.a, aL: L.a, lost: full * gPre + cost2 * gPost };
  });

  const k = groups.reduce((s, g) => s + g.n, 0);
  const bothA = players * ante + full + k * full; // the pot if everyone still in shows down
  const oneWay = (me, other) => {
    const v = new Float64Array(NUM_CLASSES);
    // Expected (win indicator * pot); `shift` = 1 also requires nobody to contend the other side.
    const dollars = (i, shift) => {
      const factors = groups.map((g) => [g[me].a[i] - shift * g[other].tot, g[me].c[i], g.n]);
      let total = bothA * shareVsMixedField(factors);
      groups.forEach((g, j) => {
        factors[j][2]--;
        total -= g.n * g.lost * shareVsMixedField(factors);
        factors[j][2]++;
      });
      return total;
    };
    for (let i = 0; i < NUM_CLASSES; i++) v[i] = 0.5 * dollars(i, 0) + 0.5 * dollars(i, 1);
    return v;
  };
  return { k, cost1, cost2, vH: oneWay('H', 'L'), vL: oneWay('L', 'H'), groups, bothA };
}

function handValueField(packed, T) {
  const h = packed & 0xffff, l = packed >>> 16;
  let best = T.vH[h] > T.vL[l] ? T.vH[h] : T.vL[l];
  // Both ways: every opponent must beat or tie us on neither side.
  let prod = 1, ok = true;
  for (const g of T.groups) {
    const s = g.aH[h] + g.aL[l] - 1;
    if (s <= 0) { ok = false; break; }
    g.s = s;
    for (let r = 0; r < g.n; r++) prod *= s;
  }
  if (ok) {
    let b = T.bothA * prod;
    for (const g of T.groups) b -= g.n * g.lost * (prod / g.s);
    if (b > best) best = b;
  }
  return best > T.cost2 ? best - T.cost2 : 0;
}
