# Token Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/raz-indri/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/raz-indri/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: 200 protocols that record no token, ranked by the implied

Token Radar v2 — fitted on 128 traded comps (LOO median error x3.59 vs x5.12
for a hand multiple, held-out twice, walk-forward, placebo control), 12-month
launch-odds hazard model, expected value = odds x fitted value, 76 costed
farm verdicts netted per hour, and all 758 protocols accounted for in lanes
(40 watchlist + 158 pre-token + 144 excluded-type + 416 already traded).
Built from the sealed DefiLlama snapshot of 2026-11-14.

## The model

- **Value**: ridge regression of `log10(market cap)` on
  `[1, log10(TVL), clipped 7d change/10, log1p(age), log1p(chains)]`, fitted
  at run time to every protocol that already trades with a recorded market
  cap. Category offsets and Huber reweighting were tested and rejected —
  both raised the leave-one-out error.
- **Validation, recomputed every run**: leave-one-out x3.59 median error
  factor, two held-out splits x4.29 / x3.26, walk-forward x3.61, placebo
  (shuffled targets) x4.88, hand-multiple baseline x5.12.
- **Launch odds**: per-category hazard `P(token by age a) = 1 - exp(-lambda*a)`
  shrunk toward the global rate, with a survivorship discount so next-12-month
  odds fall with age. Held-out Brier 0.182 vs 0.246 for the base rate.
- **Farm verdicts**: netted for a stated reference farmer ($2,500 capital,
  farming capital assumed 4% of TVL, 5% allocation pool, gas on the cheapest
  chain, hours by category). Farm >= $50/hour, thin $12-50, skip below.
- **Coverage**: no silent truncation — every one of the 758 protocols sits in
  a named lane with its reason; traded protocols are separated at recorded
  market cap and never ranked as pre-token.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

`main.ts` (Node 22, standard library only) writes `board.json` (758 rows),
`data.js`, copies `dashboard/` and `screenshots/` to the output directory,
and writes `dossier.json` with `buildDossier` from `vendor/makefun-board.ts`.
Deterministic: same snapshot in, same bytes out. The dashboard is a
dependency-free page (no network) with lane tabs, search/category/chain/
verdict filters, sortable columns, a detail view per protocol
(`#detail=<slug>`), and an integrity strip the program recomputes each run.
