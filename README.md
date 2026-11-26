# Token Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/raz-indri/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/raz-indri/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: 200 protocols that record no token, ranked by the implied
value a launch could carry, each with a concrete farm plan. Built from the sealed
DefiLlama snapshot of 2026-11-14 (758 protocols, watchlist floor $50M).

## The model

Every number comes from the snapshot's own figures — no protocol is hard-coded
by name. For each protocol:

- **Base multiple of TVL** — 0.55&times; for the smallest protocols, sliding
  smoothly to 0.28&times; near $1B of TVL.
- **Momentum** — the 7-day TVL change moves the value by up to +32% / −16%.
- **Maturity** — each year a protocol has run while recording no token adds up
  to +30% over four years.
- **Diversification** — each extra chain its TVL sits on adds 4%, up to +24%.

Implied value = TVL × base × momentum × maturity × diversification. The board
holds the 40 watchlist protocols plus the 160 pre-token protocols below the
$50M floor with the largest TVL. Protocols whose token already trades never
enter the board; the dashboard shows the 12 largest live tokens separately as
a market-cap-to-TVL comparison set.

“Records no token” means the snapshot lists no CoinGecko id and no symbol for
the protocol. That is a record, not a proof, and the implied value is this
radar's own claim — not a prediction that a token launches, or when.

## Farm plans

Each row carries 6 steps generated from the protocol's own record: its
category (what to actually do), its main chain (what gas costs), its TVL tier
(how much size to put in) and its age (how long to stay). Every step names an
action, an approximate cost and a time estimate.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

`main.ts` (Node 22, standard library only) writes `board.json`, `data.js`,
copies `dashboard/` and `screenshots/` to the output directory, and writes
`dossier.json` with `buildDossier` from `vendor/makefun-board.ts`. Two runs
on the same snapshot produce byte-identical output.

## Dashboard

`dashboard/` is a dependency-free page (no network): a sortable, filterable
board, a detail view per protocol (open one with `#/protocol/<slug>`), a
filtered view (`#/filter?...`), and the live-token comparison table.
