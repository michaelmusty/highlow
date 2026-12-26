// Five-card draw high/low (declare) engine.
//
// Cards are integers 0..51: card = rank * 4 + suit, rank 0..12 = 2..A, suit 0..3 = c d h s.
//
// Every five-card hand gets two "strengths", each an ordinal 0..7461 where bigger wins:
//   hi: standard poker ranking, ace high (A-2-3-4-5 is a five-high straight).
//   lo: ace plays low, straights and flushes count against you, lowest hand wins.
//       Best low is 6-4-3-2-A (strength 7461). A-K-Q-J-T is NOT a straight for low
//       (it is a king-high no-pair), because the ace is low when declared low.

export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';
export const NUM_CLASSES = 7462;

export const HI_CATEGORIES = [
  'High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight',
  'Flush', 'Full house', 'Four of a kind', 'Straight flush',
];
// Low bins, best to worst. Bins 0..7 are no-pair hands named by their highest card.
export const LO_BINS = [
  '6 low', '7 low', '8 low', '9 low', 'T low', 'J low', 'Q low', 'K low',
  'Pair', 'Two pair', 'Three of a kind', 'Straight or worse',
];

// Rank keys chosen so every five-card rank multiset has a unique sum (verified at build).
const RANK_KEY = [0, 1, 5, 22, 94, 312, 992, 2422, 5624, 12522, 19998, 43258, 79415];
const MAX_KEY = 4 * RANK_KEY[12] + RANK_KEY[11];

// Score a hand in a given rank system (ranks 0..12, bigger rank = bigger card).
// Returns { cat, order } where order lists ranks by (count desc, rank desc).
function classify(ranks, flush, wheel) {
  const counts = new Array(13).fill(0);
  for (const r of ranks) counts[r]++;
  const groups = [];
  for (let r = 12; r >= 0; r--) if (counts[r]) groups.push([counts[r], r]);
  groups.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const shape = groups.map((g) => g[0]).join('');
  let order = [];
  for (const [n, r] of groups) for (let i = 0; i < n; i++) order.push(r);
  let cat;
  if (shape === '11111') {
    let straight = order[0] - order[4] === 4;
    if (wheel && order[0] === 12 && order[1] === 3) {
      straight = true;
      order = [3, 2, 1, 0, 12]; // five-high straight
    }
    cat = straight ? (flush ? 8 : 4) : flush ? 5 : 0;
  } else {
    cat = { 2111: 1, 221: 2, 311: 3, 32: 6, 41: 7 }[shape];
  }
  let score = cat;
  for (const r of order) score = score * 13 + r;
  return { cat, order, score };
}

function build() {
  const classes = [];
  const seen = new Set();
  for (let a = 0; a < 13; a++) for (let b = a; b < 13; b++) for (let c = b; c < 13; c++)
    for (let d = c; d < 13; d++) for (let e = d; e < 13; e++) {
      if (a === e) continue; // five of a kind
      const ranks = [a, b, c, d, e];
      const key = ranks.reduce((s, r) => s + RANK_KEY[r], 0);
      if (seen.has(key)) throw new Error('rank key collision');
      seen.add(key);
      const distinct = a < b && b < c && c < d && d < e;
      for (const flush of distinct ? [0, 1] : [0]) {
        const hi = classify(ranks, flush, true);
        const lo = classify(ranks.map((r) => (r + 1) % 13), flush, false);
        classes.push({ key, flush, hi, lo });
      }
    }
  if (classes.length !== NUM_CLASSES) throw new Error('class count ' + classes.length);

  const table = new Uint32Array(2 * (MAX_KEY + 1));
  const hiCat = new Uint8Array(NUM_CLASSES);
  const loBin = new Uint8Array(NUM_CLASSES);
  const hiCards = new Array(NUM_CLASSES);
  const loCards = new Array(NUM_CLASSES);
  const LOW_RANKS = 'A23456789TJQK';

  classes.sort((x, y) => x.hi.score - y.hi.score);
  classes.forEach((c, i) => {
    c.hiStrength = i;
    hiCat[i] = c.hi.cat;
    hiCards[i] = c.hi.order.map((r) => RANKS[r]).join('');
  });
  classes.sort((x, y) => y.lo.score - x.lo.score); // lowest score = strongest low
  classes.forEach((c, i) => {
    c.loStrength = i;
    const { cat, order } = c.lo;
    loBin[i] = cat === 0 ? order[0] - 5 : cat === 1 ? 8 : cat === 2 ? 9 : cat === 3 ? 10 : 11;
    loCards[i] = order.map((r) => LOW_RANKS[r]).join('');
    c.loCat = cat;
  });
  const loCat = new Uint8Array(NUM_CLASSES);
  for (const c of classes) {
    table[c.key * 2 + c.flush] = c.hiStrength | (c.loStrength << 16);
    loCat[c.loStrength] = c.loCat;
  }
  // Same shape as `table`, but yields (hi category | lo bin << 16) directly.
  const binTable = new Uint32Array(table.length);
  for (const c of classes) {
    binTable[c.key * 2 + c.flush] = hiCat[c.hiStrength] | (loBin[c.loStrength] << 16);
  }
  return { table, binTable, hiCat, loBin, loCat, hiCards, loCards };
}

const B = build();
export const TABLE = B.table; // key*2+flush -> hiStrength | loStrength << 16
export const BIN_TABLE = B.binTable; // key*2+flush -> hiCategory | loBin << 16
export const HI_CAT = B.hiCat; // hiStrength -> index into HI_CATEGORIES
export const LO_BIN = B.loBin; // loStrength -> index into LO_BINS

export const CARD_KEY = new Uint32Array(52);
export const CARD_SUIT = new Uint8Array(52); // one-hot suit bit
for (let c = 0; c < 52; c++) {
  CARD_KEY[c] = RANK_KEY[c >> 2];
  CARD_SUIT[c] = 1 << (c & 3);
}

export function parseCard(s) {
  const r = RANKS.indexOf(s[0].toUpperCase());
  const u = SUITS.indexOf(s[1].toLowerCase());
  if (s.length !== 2 || r < 0 || u < 0) throw new Error('bad card: ' + s);
  return r * 4 + u;
}
export function parseHand(str) {
  const cards = str.trim().split(/[\s,]+/).map(parseCard);
  if (new Set(cards).size !== cards.length) throw new Error('duplicate card');
  return cards;
}
export const cardName = (c) => RANKS[c >> 2] + SUITS[c & 3];

function lookup(cards) {
  let key = 0, m = 0;
  for (const c of cards) { key += CARD_KEY[c]; m |= CARD_SUIT[c]; }
  return TABLE[key * 2 + ((m & (m - 1)) === 0 ? 1 : 0)];
}
export function evaluate(cards) {
  const v = lookup(cards);
  return { hi: v & 0xffff, lo: v >>> 16 };
}
export function describeHi(strength) {
  return HI_CATEGORIES[HI_CAT[strength]] + ' ' + B.hiCards[strength];
}
export function describeLo(strength) {
  const names = ['No pair', 'Pair', 'Two pair', 'Three of a kind', 'Straight',
    'Flush', 'Full house', 'Four of a kind', 'Straight flush'];
  return names[B.loCat[strength]] + ' ' + B.loCards[strength];
}

// The 26 draw options under a three-card limit: bit i set = keep card i.
export const KEEP_MASKS = [];
for (let m = 31; m >= 0; m--) {
  const n = (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1) + ((m >> 4) & 1);
  if (n >= 2) KEEP_MASKS.push(m);
}
KEEP_MASKS.sort((a, b) => popcount(b) - popcount(a) || b - a);
function popcount(m) { let n = 0; for (; m; m &= m - 1) n++; return n; }

// Core loop. Tally every way to draw `d` cards (0..3) from `deck` onto kept cards
// summarised by (key, suits). `tbl` is TABLE or BIN_TABLE; counts go to outHi/outLo.
export function countDraws(key, suits, d, deckKey, deckSuit, n, tbl, outHi, outLo) {
  let v;
  if (d === 0) {
    v = tbl[key * 2 + ((suits & (suits - 1)) === 0 ? 1 : 0)];
    outHi[v & 0xffff]++; outLo[v >>> 16]++;
  } else if (d === 1) {
    for (let i = 0; i < n; i++) {
      const m = suits | deckSuit[i];
      v = tbl[(key + deckKey[i]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)];
      outHi[v & 0xffff]++; outLo[v >>> 16]++;
    }
  } else if (d === 2) {
    for (let i = 0; i < n - 1; i++) {
      const k1 = key + deckKey[i], m1 = suits | deckSuit[i];
      for (let j = i + 1; j < n; j++) {
        const m = m1 | deckSuit[j];
        v = tbl[(k1 + deckKey[j]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)];
        outHi[v & 0xffff]++; outLo[v >>> 16]++;
      }
    }
  } else {
    for (let i = 0; i < n - 2; i++) {
      const k1 = key + deckKey[i], m1 = suits | deckSuit[i];
      for (let j = i + 1; j < n - 1; j++) {
        const k2 = k1 + deckKey[j], m2 = m1 | deckSuit[j];
        for (let k = j + 1; k < n; k++) {
          const m = m2 | deckSuit[k];
          v = tbl[(k2 + deckKey[k]) * 2 + ((m & (m - 1)) === 0 ? 1 : 0)];
          outHi[v & 0xffff]++; outLo[v >>> 16]++;
        }
      }
    }
  }
}

const deckKey = new Uint32Array(47);
const deckSuit = new Uint8Array(47);

// Exact analysis of one five-card hand: every draw option, every possible outcome.
// With { full: true } the hi/lo arrays are histograms over all 7462 strengths;
// otherwise they are binned by HI_CATEGORIES / LO_BINS.
export function analyzeHand(hand, { full = false } = {}) {
  if (hand.length !== 5 || new Set(hand).size !== 5) throw new Error('need five distinct cards');
  let n = 0;
  for (let c = 0; c < 52; c++) {
    if (!hand.includes(c)) { deckKey[n] = CARD_KEY[c]; deckSuit[n] = CARD_SUIT[c]; n++; }
  }
  const tbl = full ? TABLE : BIN_TABLE;
  return KEEP_MASKS.map((mask) => {
    const kept = hand.filter((_, i) => mask & (1 << i));
    const discards = hand.filter((_, i) => !(mask & (1 << i)));
    let key = 0, suits = 0;
    for (const c of kept) { key += CARD_KEY[c]; suits |= CARD_SUIT[c]; }
    const hi = new Uint32Array(full ? NUM_CLASSES : HI_CATEGORIES.length);
    const lo = new Uint32Array(full ? NUM_CLASSES : LO_BINS.length);
    countDraws(key, suits, discards.length, deckKey, deckSuit, 47, tbl, hi, lo);
    const d = discards.length;
    const total = d === 0 ? 1 : d === 1 ? 47 : d === 2 ? 1081 : 16215;
    return { mask, kept, discards, draw: d, total, hi, lo };
  });
}
