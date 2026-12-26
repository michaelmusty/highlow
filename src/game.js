// Rules of the showdown, for playing out complete hands (see scripts/simulate.js).

export const HIGH = 0, LOW = 1, BOTH = 2;

// Split `pot` among the players who show down. `entries` is a list of
// { hi, lo, declare } with strengths where larger is better. Returns each one's winnings.
//
// Half the pot goes to the best high among those who declared high, half to the best low
// among those who declared low; ties split that half; an uncontested side still wins its
// half, and if nobody declared one way the other side takes everything.
// A player who declares both ways takes the whole pot only by beating every contender on
// each side outright. Otherwise they win nothing and the pot is settled among the rest.
export function settle(pot, entries) {
  const won = new Array(entries.length).fill(0);
  if (!entries.length) return won;
  const contends = (e, side) => e.declare === side || e.declare === BOTH;
  for (let i = 0; i < entries.length; i++) {
    const me = entries[i];
    if (me.declare !== BOTH) continue;
    const scoops = entries.every((e, j) => j === i
      || ((!contends(e, HIGH) || e.hi < me.hi) && (!contends(e, LOW) || e.lo < me.lo)));
    if (scoops) { won[i] = pot; return won; }
  }
  const half = (side, key) => {
    let best = -1, idx = [];
    entries.forEach((e, i) => {
      if (e.declare !== side) return;
      if (e[key] > best) { best = e[key]; idx = [i]; } else if (e[key] === best) idx.push(i);
    });
    return idx;
  };
  const hi = half(HIGH, 'hi'), lo = half(LOW, 'lo');
  if (!hi.length && !lo.length) {
    // Everyone declared both ways and nobody scooped: nothing in the rules covers it, so split.
    return won.fill(pot / entries.length);
  }
  const pay = (idx, amount) => idx.forEach((i) => { won[i] += amount / idx.length; });
  if (!lo.length) pay(hi, pot);
  else if (!hi.length) pay(lo, pot);
  else { pay(hi, pot / 2); pay(lo, pot / 2); }
  return won;
}

// Small seedable random number generator (mulberry32): returns a function giving [0, 1).
export function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
