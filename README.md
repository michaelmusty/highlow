# highlow

Exact analysis of five-card draw high/low with a declare.

## Rules modelled

- 52 cards, no wilds, no joker. One draw, three-card limit.
- High: standard poker ranking.
- Low: the ace is low, and straights and flushes count against you, so the best low is
  6-4-3-2-A. No qualifier.
- Declare high, low, or both. A both-ways declare must win both outright (a tie loses both).

- A-K-Q-J-T declared low is a king-high no-pair, not a straight.
- Declares are simultaneous (chips in fist).

## Layout

- `src/engine.js` — hand evaluator and exact draw enumeration (shared by Node and the browser).
- `src/model.js` — pot-share model: what a finished hand is worth against N-1 opponents.
- `scripts/solve.js` — `npm run solve` finds how sensible opponents draw and declare for
  2–7 players (about 30 minutes) and writes `data/population.bin` for the app.
- `scripts/hand.js` — `npm run hand -- "As 2d 3c 4h Ks" 4` ranks every draw option for one hand
  at a four-player table.
- `scripts/enumerate.js` — `npm run enumerate` runs all 134,459 distinct starting hands
  against all 26 draw options (23.3 billion outcomes, about 12 seconds on 8 cores).
- `index.html`, `web/app.js` — the web app. Run `npm run serve` and open http://localhost:8000.
- `npm test` — evaluator and enumeration checks.

## Pot-share model

Each draw is scored by its expected share of the pot at showdown, declaring whichever of
high, low or both is worth most with the finished hand. Opponents are assumed to do the
same; the solver iterates until that is roughly self-consistent.

Simplifications: no betting and no folding (every player sees the showdown), and
opponents' hands are treated as independent of each other and of your cards.
