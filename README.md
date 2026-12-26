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

Betting in the real game (only partly modelled, see below):

- $1 ante.
- Three betting rounds: before the draw, after the draw, and after the declare.
- Bets are $0.50 to $3 in 50-cent steps, with at most three raises, so a round costs a
  player at most $12.
- Checking and check-raising are allowed.
- The deal rotates. Players draw in turn and the dealer draws last, which is an advantage.
- An unraised pot usually costs $1.50 to $2 to draw; the pot is raised before the draw
  often enough that two or three players staying is common.
- If one side is locked up after the declare, that player takes their half and can no
  longer bet; the players contesting the other half keep betting on the side for it.

## Layout

- `src/engine.js` — hand evaluator and exact draw enumeration (shared by Node and the browser).
- `src/model.js` — value model: what a hand is worth in dollars against N-1 opponents.
- `scripts/solve.js` — `npm run solve` finds how sensible opponents fold, draw and declare
  for 2–7 players (about 45 minutes per betting model) and writes
  `data/<name>/population.bin`, `bydraw.bin` (the same population split by how many
  cards were drawn) and `model.json` for the app.
- `src/game.js`, `scripts/simulate.js` — `npm run simulate -- full 4 400000 blind` deals
  complete hands from one deck and plays them out, to check the solver against real
  cards and to compare strategies seat by seat.
- `scripts/hand.js` — `npm run hand -- "As 2d 3c 4h Ks" 4` ranks every draw option for one hand
  at a four-player table.
- `scripts/enumerate.js` — `npm run enumerate` runs all 134,459 distinct starting hands
  against all 26 draw options (23.3 billion outcomes, about 12 seconds on 8 cores).
- `index.html`, `web/app.js` — the web app. Run `npm run serve` and open http://localhost:8000.
  The address bar holds the current hand and settings, so a link can be shared, e.g.
  `?hand=As-2d-3c-4h-Ks&players=5&bets=full&opp=pat,draw1`.
- `.github/workflows/site.yml` — runs the tests and publishes the app to GitHub Pages on
  every push to `main`.
- `npm test` — evaluator and enumeration checks.

## Value model

Each draw is scored by its **profit**: the average dollars won or lost from the moment
you look at your cards, with the $1 ante already paid. Folding is worth $0.

### What the model assumes

1. **Two fixed prices stand in for the betting.** It costs $3 to draw, and a further $6
   after the draw to declare and show down. That is one $3 bet, called, in each of the
   three real betting rounds, with the last two rounds merged. There are no raises.
   Both prices are arguments to `scripts/solve.js`. Three versions are solved:

   | Name | To draw | To show down | Meant to resemble |
   |---|---|---|---|
   | `full` | $3 | $6 | a raised pot: two or three players stay |
   | `small` | $1.50 | $3 | a pot nobody raised: more players stay |
   | `none` | $0 | $0 | baseline with no betting and no folding; ranks draws by pot share |
2. **Two chances to fold.** A player folds before the draw if no draw is worth $3, and
   folds after the draw if the finished hand is not worth $6. Money already paid stays
   in the pot.
3. **How the pot is split.** Half goes to the best high among those who declared high,
   half to the best low among those who declared low. If nobody contends one side, the
   winner of the other side takes the whole pot. Ties split that half. A both-ways
   declare takes the whole pot only if it beats every contender on each side outright;
   otherwise it gets nothing.
4. **Your draw is exact.** Every way of drawing from the 47 cards you cannot see is
   counted, with no sampling.
5. **Your declare is the best of three.** With the finished hand you declare whichever of
   high, low or both has the largest expected value. The choice uses only your own five
   cards; it does not depend on how many opponents are still in.
6. **Opponents all play the same way you do.** They fold, draw and declare by the same
   profit rule. The solver (`scripts/solve.js`) finds the mix of hands this produces when
   everyone does it at once: it starts from a guess, works out the best play for all
   134,459 distinct starting hands against that guess, blends the result into the guess,
   and repeats.
7. **Opponents are independent.** Each opponent is treated as a separate random draw
   from that mix. Your cards are not removed from their possible hands, and their hands
   are not removed from each other's.
8. **Opponents learn nothing.** They do not react to how many cards another player drew,
   to position, or to who folded.

   You can, though. The app lets you set what each opponent has been seen to do (folded,
   still in, stood pat, drew 1, 2 or 3). Their likely hands are then narrowed to the
   hands that play that way in the solved strategy (`buildFieldTables` in
   `src/model.js`). Because the opponents themselves stay blind, values computed this
   way are optimistic. The clearest case: against players who all drew three, the model
   often has you declaring low with nothing, since none of them will.
9. **No mixing or deception.** A given finished hand always does the same thing. Nobody
   bluffs, stands pat on a weak hand, or declares against their hand.

### How a real game differs

- **Betting is a decision, not a price.** Real bets range from $0.50 to $3 and can be
  raised three times. Strong hands bet and raise to build the pot, weak hands can often
  check and draw for free, and the price you face depends on who is betting. The model
  charges everyone the same $3 and $6 regardless.
- **The bet after the declare.** Once declarations are revealed a player may find a side
  uncontested or hopeless, and the last round (and any side betting for one half) plays
  very differently. The model folds that round into the $6.
- **Visible draws cut both ways.** Everyone sees how many cards each player takes, and
  everyone adjusts their own draw and declare. The model lets only you do that.
- **Position.** Acting later is an advantage in both the betting and the draw.
- **Reading the declare.** With chips in the fist the declare is simultaneous, but
  players still guess from the draws and betting who is going which way, and steer
  toward the less crowded side. The model only knows the long-run half-and-half split.
- **Bluffing.** Standing pat on nothing and betting, or declaring the "wrong" way to take
  an uncontested half, are real plays the model never makes or faces.
- **Card removal.** If you hold three aces, opponents are less likely to hold aces and
  low draws are slightly weaker. The model ignores this for opponents' hands.
- **Imperfect opponents.** Real players have habits and make mistakes; the model's
  opponents all follow the same rule.

### What a game-theory-optimal analysis would need

The current model solves a simplified game (points 1-9). A game-theory-optimal solution
means solving the real game: betting, visible draws, declare and showdown, where each
player's strategy is unexploitable given what they can see. That needs:

1. **A complete rule set**: antes, betting structure and limits, raise caps, the order of
   action, the number of betting rounds (including whether there is a bet after the
   declare), and any opening requirements.
2. **A game tree with hidden information.** Decisions depend on your cards plus everything
   public: the betting so far and how many cards each player drew.
3. **A different solver.** The standard method is counterfactual regret minimisation
   (CFR), which also finds the mixed strategies (bluffing frequencies, mixed declares)
   that the current solver cannot represent.
4. **Hand grouping.** 134,459 starting hands times every betting and draw history is too
   large to solve directly, so similar hands are grouped into buckets. The exact
   enumeration in `src/engine.js` is what makes good buckets possible.
5. **Card removal handled properly**, by dealing real hands rather than drawing
   opponents independently.
6. **A faster implementation**, probably in a compiled language, since CFR needs many
   passes over a far larger tree.

Two players is the tractable case: CFR provably converges to an unexploitable strategy.
With three or more players there is no such guarantee, and "optimal" is not even uniquely
defined, because the best play depends on how the other players interact. CFR still
produces strong strategies at those sizes in practice, but they are not optimal in the
strict sense.

Steps between here and there, cheapest first: let opponents react to each other's draws; deal real hands to capture card
removal; then a two-player CFR solve with a fixed betting structure.
