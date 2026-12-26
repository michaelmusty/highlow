// Showdown value model.
//
// A "population" describes one opponent's final hand at the declare:
//   cH[h] = chance they contend for high holding high-strength h
//   cL[l] = chance they contend for low holding low-strength l
// Opponents are treated as independent draws from the population (their cards are not
// removed from the hero's deck), and there is no betting or folding: value is the
// expected share of the pot at showdown.
import { TABLE, NUM_CLASSES, CARD_KEY, CARD_SUIT } from './engine.js';

// Expected 1/(1+ties) * [nobody better], for k independent opponents, where each is
// "not better and not tied" with chance a and "tied" with chance t.
function shareVsField(a, t, k) {
  if (t < 1e-12) return Math.pow(a, k);
  return (Math.pow(a + t, k + 1) - Math.pow(a, k + 1)) / ((k + 1) * t);
}

function oneWay(c, k) {
  const v = new Float64Array(NUM_CLASSES); // pot share from declaring this way
  const a = new Float64Array(NUM_CLASSES); // chance one opponent neither beats nor ties us this way
  let total = 0;
  for (let i = 0; i < NUM_CLASSES; i++) total += c[i];
  let below = 0;
  for (let i = 0; i < NUM_CLASSES; i++) {
    a[i] = 1 - (total - below);
    // Half the pot for winning our side; the other half too if nobody contends the other side.
    v[i] = 0.5 * shareVsField(a[i], c[i], k) + 0.5 * shareVsField(below, c[i], k);
    below += c[i];
  }
  return { v, a };
}

// Lookup tables for a hero facing k opponents drawn from the population.
export function buildTables(cH, cL, k) {
  const H = oneWay(cH, k);
  const L = oneWay(cL, k);
  return { k, vH: H.v, vL: L.v, aH: H.a, aL: L.a };
}

// Value of a final hand: best of declaring high, low, or both ways.
// Both ways must beat every contender on each side outright, and then takes the whole pot.
// Returns the value; `declareOf` returns 0 = high, 1 = low, 2 = both.
export function handValue(packed, T) {
  const h = packed & 0xffff, l = packed >>> 16;
  let best = T.vH[h] > T.vL[l] ? T.vH[h] : T.vL[l];
  const s = T.aH[h] + T.aL[l] - 1;
  if (s > 0) {
    let b = s;
    for (let i = 1; i < T.k; i++) b *= s;
    if (b > best) best = b;
  }
  return best;
}
export function declareOf(packed, T) {
  const h = packed & 0xffff, l = packed >>> 16;
  const v = handValue(packed, T);
  if (v === T.vH[h]) return 0;
  if (v === T.vL[l]) return 1;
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

// Sum of handValue over every way to draw d cards. This is the hot loop of the solver.
export function sumDrawValues(key, suits, d, deckKey, deckSuit, n, T) {
  const { vH, vL, aH, aL, k } = T;
  let sum = 0, v, h, l, best, s, b, m;
  if (d === 0) return handValue(TABLE[key * 2 + ((suits & (suits - 1)) === 0 ? 1 : 0)], T);
  if (d === 1) {
    for (let i = 0; i < n; i++) {
      m = suits | deckSuit[i];
      v = TABLE[(key + deckKey[i]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)];
      h = v & 0xffff; l = v >>> 16;
      best = vH[h] > vL[l] ? vH[h] : vL[l];
      s = aH[h] + aL[l] - 1;
      if (s > 0) { b = s; for (let p = 1; p < k; p++) b *= s; if (b > best) best = b; }
      sum += best;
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
        if (s > 0) { b = s; for (let p = 1; p < k; p++) b *= s; if (b > best) best = b; }
        sum += best;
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
        if (s > 0) { b = s; for (let p = 1; p < k; p++) b *= s; if (b > best) best = b; }
        sum += best;
      }
    }
  }
  return sum;
}

export const DRAW_TOTALS = [1, 47, 1081, 16215];

// Value every draw option of one hand: expected pot share, and how often the finished
// hand declares high / low / both. Returns one entry per mask, in the order given.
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
    const declare = [0, 0, 0];
    let sum = 0;
    forEachDraw(key, suits, d, deckKey, deckSuit, 47, (packed) => {
      sum += handValue(packed, T);
      declare[declareOf(packed, T)]++;
    });
    return { mask, potShare: sum / DRAW_TOTALS[d], declare: declare.map((x) => x / DRAW_TOTALS[d]) };
  });
}

// population.bin layout: for N = 2..7 players, cH then cL, each NUM_CLASSES float32.
export function tablesFromPopulation(float32, players) {
  const off = (players - 2) * 2 * NUM_CLASSES;
  return buildTables(
    float32.subarray(off, off + NUM_CLASSES),
    float32.subarray(off + NUM_CLASSES, off + 2 * NUM_CLASSES),
    players - 1,
  );
}
