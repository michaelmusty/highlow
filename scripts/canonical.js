// Distinct starting hands when suits are interchangeable.

// All 24 suit permutations, as card -> card maps.
export function suitPerms() {
  const out = [];
  const rec = (p, rest) => {
    if (!rest.length) return out.push(p);
    rest.forEach((s, i) => rec([...p, s], rest.filter((_, j) => j !== i)));
  };
  rec([], [0, 1, 2, 3]);
  return out.map((p) => Uint8Array.from({ length: 52 }, (_, c) => (c >> 2) * 4 + p[c & 3]));
}

// Canonical representative of each suit-equivalence class (as a base-52 code of its
// sorted cards), with the number of real hands it stands for. Order is deterministic.
export function canonicalHands() {
  const perms = suitPerms();
  const seen = new Map();
  const t = [0, 0, 0, 0, 0];
  for (let a = 0; a < 48; a++) for (let b = a + 1; b < 49; b++) for (let c = b + 1; c < 50; c++)
    for (let d = c + 1; d < 51; d++) for (let e = d + 1; e < 52; e++) {
      let best = Infinity;
      for (const p of perms) {
        t[0] = p[a]; t[1] = p[b]; t[2] = p[c]; t[3] = p[d]; t[4] = p[e];
        t.sort((x, y) => x - y);
        const code = (((t[0] * 52 + t[1]) * 52 + t[2]) * 52 + t[3]) * 52 + t[4];
        if (code < best) best = code;
      }
      seen.set(best, (seen.get(best) || 0) + 1);
    }
  return { codes: Float64Array.from(seen.keys()), mult: Uint32Array.from(seen.values()) };
}

export function decodeHand(code) {
  const h = [0, 0, 0, 0, 0];
  for (let i = 4; i >= 0; i--) { h[i] = code % 52; code = Math.floor(code / 52); }
  return h;
}
