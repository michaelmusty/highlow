import {
  analyzeHand, evaluate, describeHi, describeLo, RANKS, KEEP_MASKS,
} from '../src/engine.js';
import { valueOptions, tablesFromPopulation } from '../src/model.js';

const SUIT_GLYPH = ['♣', '♦', '♥', '♠'];
const TYPICAL = 5; // distinct draws shown by default
const isRed = (c) => (c & 3) === 1 || (c & 3) === 2;
const label = (c) => RANKS[c >> 2] + SUIT_GLYPH[c & 3];
const pct = (v, digits = 1) => (100 * v).toFixed(digits) + '%';
const money = (v) => (v < 0 ? '−$' : '+$') + Math.abs(v).toFixed(2);
function sum(arr, from, to) { let s = 0; for (let i = from; i <= to; i++) s += arr[i]; return s; }

const COLUMNS = [
  { name: 'Keep', get: (o) => -o.draw },
  { name: 'Discard', get: (o) => -o.draw },
  { name: 'Draw', get: (o) => o.draw, text: (o) => o.draw },
  { name: 'Profit', get: (o) => o.profit, text: (o) => (o.profit == null ? '—' : baseline() ? pct(o.profit / players()) : money(o.profit)) },
  { name: 'After the draw', cls: 'decl', get: (o) => (o.declare ? o.declare[1] : 0), text: declareText },
  ...['6 low', '7 low', '8 low', '9 low', 'T low', 'J low', 'Q low', 'K low', 'Pair'].map((n, b) => ({
    name: n, cls: b === 0 ? 'lo-start' : '', pct: true,
    get: (o) => sum(o.lo, 0, b) / o.total,
  })),
  ...['Pair', 'Two pair', 'Trips', 'Straight', 'Flush', 'Full house'].map((n, i) => ({
    name: n, cls: i === 0 ? 'hi-start' : '', pct: true,
    get: (o) => sum(o.hi, i + 1, o.hi.length - 1) / o.total,
  })),
];
function declareText(o) {
  if (!o.declare) return '—';
  return ['high', 'low', 'both', 'fold'].map((n, i) => [o.declare[i], n])
    .filter(([v]) => v >= 0.0005).sort((a, b) => b[0] - a[0])
    .map(([v, n]) => `${n} ${pct(v, 0)}`).join(', ');
}

const deckEl = document.getElementById('deck');
const statusEl = document.getElementById('status');
const patEl = document.getElementById('pat');
const verdictEl = document.getElementById('verdict');
const table = document.getElementById('results');
const tbody = table.querySelector('tbody');
const playersEl = document.getElementById('players');
const allEl = document.getElementById('all');
const selected = [];
let options = [];
let sortCol = 3;
const baseline = () => meta && meta.cost1 === 0 && meta.cost2 === 0; // no betting: show pot share
const players = () => Number(playersEl.value);
const models = {}; // bets name -> { population, meta }
let population = null;
let meta = null;

for (let n = 2; n <= 7; n++) playersEl.add(new Option(n, n, n === 4, n === 4));
playersEl.addEventListener('change', update);
const betsEl = document.getElementById('bets');
betsEl.addEventListener('change', update);
allEl.addEventListener('change', render);

// Deck grid: one row per suit (spades first), aces on the left.
const buttons = new Map();
for (const suit of [3, 2, 1, 0]) {
  for (let r = 12; r >= 0; r--) {
    const c = r * 4 + suit;
    const b = document.createElement('button');
    b.textContent = label(c);
    if (isRed(c)) b.classList.add('red');
    b.addEventListener('click', () => toggle(c));
    deckEl.append(b);
    buttons.set(c, b);
  }
}

COLUMNS.forEach((col, i) => {
  const th = document.createElement('th');
  th.textContent = col.name;
  if (col.cls) th.className = col.cls;
  th.addEventListener('click', () => { sortCol = i; render(); });
  document.getElementById('cols').append(th);
});

document.getElementById('random').addEventListener('click', () => {
  selected.length = 0;
  while (selected.length < 5) {
    const c = Math.floor(Math.random() * 52);
    if (!selected.includes(c)) selected.push(c);
  }
  update();
});
document.getElementById('clear').addEventListener('click', () => { selected.length = 0; update(); });

function toggle(c) {
  const i = selected.indexOf(c);
  if (i >= 0) selected.splice(i, 1);
  else if (selected.length < 5) selected.push(c);
  update();
}

function update() {
  for (const [c, b] of buttons) b.classList.toggle('on', selected.includes(c));
  if (selected.length < 5) {
    statusEl.textContent = `${selected.length} of 5 cards chosen`;
    patEl.textContent = '';
    verdictEl.textContent = '';
    table.hidden = true;
    return;
  }
  ({ population, meta } = models[betsEl.value] || { population: null, meta: null });
  const hand = [...selected].sort((a, b) => b - a);
  const pat = evaluate(hand);
  statusEl.textContent = population ? '' : 'Model data not loaded; showing raw odds only.';
  const dealt = `As dealt: ${describeHi(pat.hi)} for high, ${describeLo(pat.lo)} for low.`;
  options = analyzeHand(hand);
  if (population) {
    const T = tablesFromPopulation(population, Number(playersEl.value), meta);
    const values = valueOptions(hand, KEEP_MASKS, T);
    options.forEach((o, i) => Object.assign(o, values[i]));
  }
  const top = population ? Math.max(...options.map((o) => o.profit)) : null;
  document.getElementById('cols').children[3].textContent = baseline() ? 'Pot share' : 'Profit';
  verdictEl.textContent = top == null ? '' : baseline()
    ? `No betting: the best draw wins ${pct(top / players())} of the pot on average (a fair share is ${pct(1 / players())}).`
    : top > 0
    ? `Play: the best draw is worth ${money(top)} on average.`
    : `Fold: no draw is worth the $${meta.cost1.toFixed(2)} to see it (best is ${money(top)}).`;
  verdictEl.className = top > 0 || baseline() ? 'play' : 'fold';
  patEl.textContent = dealt;
  // Draws that keep equivalent cards (same odds everywhere) are duplicates of each other.
  const seen = new Set();
  for (const o of options) {
    const sig = [o.draw, o.profit, ...o.hi, ...o.lo].join(',');
    o.duplicate = seen.has(sig);
    seen.add(sig);
  }
  table.hidden = false;
  render();
}

function cardsCell(cards) {
  const td = document.createElement('td');
  if (!cards.length) td.textContent = '—';
  cards.forEach((c, i) => {
    const s = document.createElement('span');
    s.textContent = (i ? ' ' : '') + label(c);
    if (isRed(c)) s.className = 'red';
    td.append(s);
  });
  return td;
}

function render() {
  let rows = [...options];
  const best = population ? rows.reduce((a, b) => (b.profit > a.profit ? b : a)) : null;
  if (!allEl.checked && population) {
    rows = rows.filter((o) => !o.duplicate).sort((a, b) => b.profit - a.profit).slice(0, TYPICAL);
  }
  const get = COLUMNS[sortCol].get;
  rows.sort((a, b) => get(b) - get(a));
  tbody.replaceChildren(...rows.map((o) => {
    const tr = document.createElement('tr');
    if (o === best && o.profit > 0) tr.className = 'best';
    tr.append(cardsCell(o.kept), cardsCell(o.discards));
    COLUMNS.slice(2).forEach((col) => {
      const td = document.createElement('td');
      const v = col.get(o);
      td.textContent = col.pct ? pct(v) : col.text(o);
      td.className = (col.cls || '') + (col.pct && v === 0 ? ' zero' : '');
      tr.append(td);
    });
    return tr;
  }));
}

const load = (url, as) => fetch(url).then((r) => (r.ok ? r[as]() : Promise.reject(new Error(r.status))));
Promise.all(['full', 'small', 'none'].map((name) => Promise.all([
  load(`data/${name}/population.bin`, 'arrayBuffer'), load(`data/${name}/model.json`, 'json'),
]).then(([buf, json]) => { models[name] = { population: new Float32Array(buf), meta: json }; })
  .catch(() => {}))).finally(update);
update();
