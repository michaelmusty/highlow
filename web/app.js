import {
  analyzeHand, evaluate, describeHi, describeLo, RANKS, SUITS, KEEP_MASKS,
} from '../src/engine.js';
import { valueOptions, buildFieldTables, SEEN } from '../src/model.js';

const SUIT_GLYPH = ['♣', '♦', '♥', '♠'];
const SEEN_LABEL = {
  unknown: 'Unknown', fold: 'Folded', in: 'In, yet to draw',
  pat: 'Stood pat', draw1: 'Drew 1', draw2: 'Drew 2', draw3: 'Drew 3',
};
const TYPICAL = 5; // distinct draws shown by default
const isRed = (c) => (c & 3) === 1 || (c & 3) === 2;
const label = (c) => RANKS[c >> 2] + SUIT_GLYPH[c & 3];
const code = (c) => RANKS[c >> 2] + SUITS[c & 3];
const pct = (v, digits = 1) => (100 * v).toFixed(digits) + '%';
const money = (v) => (v < 0 ? '−$' : '+$') + Math.abs(v).toFixed(2);
function sum(arr, from, to) { let s = 0; for (let i = from; i <= to; i++) s += arr[i]; return s; }

const $ = (id) => document.getElementById(id);
const deckEl = $('deck'), statusEl = $('status'), patEl = $('pat'), verdictEl = $('verdict');
const table = $('results'), tbody = table.querySelector('tbody');
const playersEl = $('players'), betsEl = $('bets'), allEl = $('all'), sortEl = $('sort'), oppsEl = $('opps');

const models = {}; // betting name -> { byDraw, meta }, or 'loading' / 'failed'
let model = null; // the one in use
const selected = [];
let field = []; // what each opponent has been seen to do
let options = [];
let sortCol = 3;

const players = () => Number(playersEl.value);
const baseline = () => model && model.meta.cost1 === 0 && model.meta.cost2 === 0; // no betting: show pot share
const informed = () => field.some((t) => t !== 'unknown');

// `short` is the label used on the phone layout, where there is no group heading.
const COLUMNS = [
  { name: 'Keep', cls: 'c-keep', get: (o) => -o.draw },
  { name: 'Discard', cls: 'c-discard', get: (o) => -o.draw },
  { name: 'Draw', cls: 'c-draw', get: (o) => o.draw, text: (o) => o.draw },
  {
    name: 'Profit', cls: 'c-value', get: (o) => o.profit,
    text: (o) => (o.profit == null ? '—' : baseline() ? pct(o.profit / players()) : money(o.profit)),
  },
  { name: 'After the draw', cls: 'decl', get: (o) => (o.declare ? o.declare[1] : 0), text: declareText },
  ...['6 low', '7 low', '8 low', '9 low', 'T low', 'J low', 'Q low', 'K low', 'Pair'].map((n, b) => ({
    name: n, short: b === 8 ? 'Pair low' : n, cls: 'lo' + (b === 0 ? ' lo-start' : ''), pct: true,
    get: (o) => sum(o.lo, 0, b) / o.total,
  })),
  ...['Pair', 'Two pair', 'Trips', 'Straight', 'Flush', 'Full house'].map((n, i) => ({
    name: n, short: ({ 'Full house': 'Full', 'Two pair': '2 pair', Straight: 'Strt' }[n] || n) + '+',
    cls: 'hi' + (i === 0 ? ' hi-start' : ''), pct: true,
    get: (o) => sum(o.hi, i + 1, o.hi.length - 1) / o.total,
  })),
];
function declareText(o) {
  if (!o.declare) return '—';
  return ['high', 'low', 'both', 'fold'].map((n, i) => [o.declare[i], n])
    .filter(([v]) => v >= 0.0005).sort((a, b) => b[0] - a[0])
    .map(([v, n]) => `${n} ${pct(v, 0)}`).join(', ');
}

// ---- Controls ----
for (let n = 2; n <= 7; n++) playersEl.add(new Option(n, n, n === 4, n === 4));

// Deck grid: one row per suit (spades first), aces on the left.
const buttons = new Map();
for (const suit of [3, 2, 1, 0]) {
  for (let r = 12; r >= 0; r--) {
    const c = r * 4 + suit;
    const b = document.createElement('button');
    b.textContent = label(c);
    b.setAttribute('aria-label', code(c));
    if (isRed(c)) b.classList.add('red');
    b.addEventListener('click', () => toggle(c));
    deckEl.append(b);
    buttons.set(c, b);
  }
}

COLUMNS.forEach((col, i) => {
  const th = document.createElement('th');
  th.textContent = col.name;
  th.className = col.cls.replace(/\bc-\w+/, '').trim();
  th.addEventListener('click', () => { sortCol = i; sortEl.value = i; render(); });
  $('cols').append(th);
  if (i >= 2) sortEl.add(new Option(col.short || col.name, i, i === 3, i === 3));
});
sortEl.addEventListener('change', () => { sortCol = Number(sortEl.value); render(); });

function buildOpponents() {
  const k = players() - 1;
  field = Array.from({ length: k }, (_, i) => field[i] || 'unknown');
  oppsEl.replaceChildren(...field.map((type, i) => {
    const wrap = document.createElement('label');
    wrap.append(`Opponent ${i + 1}`);
    const sel = document.createElement('select');
    for (const t of SEEN) sel.add(new Option(SEEN_LABEL[t], t, t === type, t === type));
    sel.addEventListener('change', () => { field[i] = sel.value; update(); });
    wrap.append(sel);
    return wrap;
  }));
}

playersEl.addEventListener('change', () => { buildOpponents(); update(); });
betsEl.addEventListener('change', update);
allEl.addEventListener('change', render);
$('random').addEventListener('click', () => {
  selected.length = 0;
  while (selected.length < 5) {
    const c = Math.floor(Math.random() * 52);
    if (!selected.includes(c)) selected.push(c);
  }
  update();
});
$('clear').addEventListener('click', () => { selected.length = 0; update(); });

function toggle(c) {
  const i = selected.indexOf(c);
  if (i >= 0) selected.splice(i, 1);
  else if (selected.length < 5) selected.push(c);
  update();
}

// ---- Shareable links: ?hand=As-2d-3c-4h-Ks&players=5&bets=full&opp=pat,draw1 ----
function readUrl() {
  const q = new URLSearchParams(location.search);
  if ([...playersEl.options].some((o) => o.value === q.get('players'))) playersEl.value = q.get('players');
  if ([...betsEl.options].some((o) => o.value === q.get('bets'))) betsEl.value = q.get('bets');
  for (const s of (q.get('hand') || '').split('-')) {
    const r = RANKS.indexOf((s[0] || '').toUpperCase()), u = SUITS.indexOf((s[1] || '').toLowerCase());
    const c = r * 4 + u;
    if (s.length === 2 && r >= 0 && u >= 0 && !selected.includes(c) && selected.length < 5) selected.push(c);
  }
  field = (q.get('opp') || '').split(',').filter((t) => SEEN.includes(t));
  if (field.some((t) => t !== 'unknown')) $('oppBox').open = true;
}
function writeUrl() {
  const q = new URLSearchParams();
  if (selected.length) q.set('hand', selected.map(code).join('-'));
  q.set('players', playersEl.value);
  q.set('bets', betsEl.value);
  if (informed()) q.set('opp', field.join(','));
  history.replaceState(null, '', '?' + q.toString());
}

// ---- Model data, fetched the first time each betting model is chosen ----
function loadModel(name) {
  if (models[name]) return;
  models[name] = 'loading';
  const get = (file, as) => fetch(`data/${name}/${file}`).then((r) => (r.ok ? r[as]() : Promise.reject(new Error(r.status))));
  Promise.all([get('bydraw.bin', 'arrayBuffer'), get('model.json', 'json')])
    .then(([buf, meta]) => { models[name] = { byDraw: new Float32Array(buf), meta }; })
    .catch(() => { models[name] = 'failed'; })
    .finally(update);
}

// ---- Analysis ----
function update() {
  for (const [c, b] of buttons) b.classList.toggle('on', selected.includes(c));
  writeUrl();
  $('oppNote').textContent = informed() ? `(${field.filter((t) => t !== 'unknown').length} set)` : '';
  loadModel(betsEl.value);
  const m = models[betsEl.value];
  model = typeof m === 'object' ? m : null;
  if (selected.length < 5) {
    statusEl.textContent = `${selected.length} of 5 cards chosen`;
    patEl.textContent = '';
    verdictEl.textContent = '';
    table.hidden = true;
    return;
  }
  statusEl.textContent = m === 'loading' ? 'Loading model…' : m === 'failed' ? 'Model data not available; showing raw odds only.' : '';
  const hand = [...selected].sort((a, b) => b - a);
  const pat = evaluate(hand);
  options = analyzeHand(hand);
  if (model) {
    const T = buildFieldTables(model.byDraw, players(), model.meta, field);
    const values = valueOptions(hand, KEEP_MASKS, T);
    options.forEach((o, i) => Object.assign(o, values[i]));
    const top = Math.max(...options.map((o) => o.profit));
    const cost = model.meta.cost1.toFixed(2);
    verdictEl.textContent = baseline()
      ? `No betting: the best draw wins ${pct(top / players())} of the pot on average (a fair share is ${pct(1 / players())}).`
      : informed()
        ? `Given what you have seen, the best draw is worth ${money(top)} on average, counting the $${cost} to draw.`
        : top > 0
          ? `Play: the best draw is worth ${money(top)} on average.`
          : `Fold: no draw is worth the $${cost} to see it (best is ${money(top)}).`;
    verdictEl.className = top > 0 || baseline() || informed() ? 'play' : 'fold';
  } else {
    verdictEl.textContent = '';
  }
  const valueName = baseline() ? 'Pot share' : 'Profit';
  $('cols').children[3].textContent = valueName;
  sortEl.options[1].textContent = valueName;
  patEl.textContent = `As dealt: ${describeHi(pat.hi)} for high, ${describeLo(pat.lo)} for low.`;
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
  const line = document.createElement('span'); // one line, even when the cell stacks on phones
  if (!cards.length) line.textContent = '—';
  cards.forEach((c, i) => {
    const s = document.createElement('span');
    s.textContent = (i ? ' ' : '') + label(c);
    if (isRed(c)) s.className = 'red';
    line.append(s);
  });
  td.append(line);
  return td;
}

function render() {
  let rows = [...options];
  const best = model ? rows.reduce((a, b) => (b.profit > a.profit ? b : a)) : null;
  if (!allEl.checked && model) {
    rows = rows.filter((o) => !o.duplicate).sort((a, b) => b.profit - a.profit).slice(0, TYPICAL);
  }
  const get = COLUMNS[sortCol].get;
  rows.sort((a, b) => get(b) - get(a));
  tbody.replaceChildren(...rows.map((o) => {
    const tr = document.createElement('tr');
    if (o === best && (o.profit > 0 || baseline() || informed())) tr.className = 'best';
    COLUMNS.forEach((col, i) => {
      const td = i === 0 ? cardsCell(o.kept) : i === 1 ? cardsCell(o.discards) : document.createElement('td');
      if (i >= 2) {
        const v = col.get(o);
        td.textContent = col.pct ? pct(v) : col.text(o);
        if (col.pct && v === 0) td.classList.add('zero');
      }
      if (col.cls) td.classList.add(...col.cls.split(' '));
      td.dataset.label = i === 3 && baseline() ? 'Pot share' : (col.short || col.name);
      tr.append(td);
    });
    return tr;
  }));
}

readUrl();
buildOpponents();
update();
