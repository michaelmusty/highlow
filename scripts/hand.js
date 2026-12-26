// Usage: node scripts/hand.js "As 2d 3c 4h Ks" [players=4]      (BETS=small or BETS=none for the other models)
// Prints every draw option (three-card limit) with exact outcome probabilities and,
// if data/population.bin exists (npm run solve), the modelled profit in dollars.
import fs from 'node:fs';
import {
  parseHand, analyzeHand, evaluate, describeHi, describeLo, cardName, KEEP_MASKS,
} from '../src/engine.js';
import { valueOptions, tablesFromPopulation } from '../src/model.js';

const args = process.argv.slice(2);
const players = /^\d$/.test(args.at(-1)) ? Number(args.pop()) : 4;
const hand = parseHand(args.join(' '));
const pat = evaluate(hand);
console.log(`Hand: ${hand.map(cardName).join(' ')}   (${players} players)`);
console.log(`  high: ${describeHi(pat.hi)}    low: ${describeLo(pat.lo)}\n`);

const pct = (n, total) => ((100 * n) / total).toFixed(1).padStart(6);
const atLeast = (arr, from) => arr.slice(from).reduce((s, x) => s + x, 0);
const atMost = (arr, to) => arr.slice(0, to + 1).reduce((s, x) => s + x, 0);

const options = analyzeHand(hand);
const dir = `../data/${process.env.BETS || 'full'}/`;
const file = new URL(dir + 'population.bin', import.meta.url);
if (fs.existsSync(file)) {
  const buf = fs.readFileSync(file);
  const pop = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const meta = JSON.parse(fs.readFileSync(new URL(dir + 'model.json', import.meta.url)));
  const values = valueOptions(hand, KEEP_MASKS, tablesFromPopulation(pop, players, meta));
  options.forEach((o, i) => Object.assign(o, values[i]));
  options.sort((a, b) => b.profit - a.profit);
  console.log(`$${meta.ante} ante, $${meta.cost1} to draw, $${meta.cost2} to show down. ${options[0].profit > 0 ? 'Play' : 'FOLD'}: best draw is worth $${options[0].profit.toFixed(2)}\n`);
}

console.log('keep            draw  profit  hi/lo/both/fold |  low: 6     <=7    <=8    <=9    <=T    <=J    <=Q    <=K  <=pair | high: pair+ 2pair+ trips+ strt+ flush+ full+');
for (const o of options) {
  const keep = o.kept.map(cardName).join(' ').padEnd(15);
  const pot = o.profit == null ? '      -' : o.profit.toFixed(2).padStart(7);
  const decl = o.declare ? o.declare.map((x) => String(Math.round(100 * x)).padStart(3)).join('/') : '              -';
  const lo = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((b) => pct(atMost(o.lo, b), o.total)).join(' ');
  const hi = [1, 2, 3, 4, 5, 6].map((c) => pct(atLeast(o.hi, c), o.total)).join(' ');
  console.log(`${keep} ${o.draw}  ${pot} ${decl} | ${lo} |      ${hi}`);
}
