// Token Radar v2 — fitted launch radar.
//
// One big change from v1 (which multiplied TVL by hand-picked constants):
// every number here is fitted to the snapshot's own traded comps at run time
// and graded on data the fit never saw. The program itself recomputes the
// validation on each run, so the dashboard's integrity strip can never drift
// from the model that produced the board.
//
// Value model: ridge regression of log10(market cap) on
//   [1, log10(TVL), clipped 7d change/10, log1p(age in years), log1p(chains)]
// fitted on every protocol that already trades with a recorded market cap.
// Launch odds: empirical token-presence rate by category and by age band,
// shrunk toward the base rate, combined on the logit scale.
// Expected value = odds x fitted value. Farm verdicts net that EV against a
// stated reference farmer's capital share, gas and hours.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols/watchlist missing');
  }
  return raw;
}

// ---------- small deterministic helpers ----------

const DAY_MS = 86_400_000;

function ageYears(p: Protocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const days = (Date.parse(asOf) - Date.parse(p.listed_at)) / DAY_MS;
  return Math.max(0, days / 365.25);
}

function hasToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

// FNV-1a hash: stable split assignment with no RNG state.
function hashOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Seeded LCG for the placebo shuffle only.
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---------- ridge regression (5 features, closed form) ----------

type Vec = number[];

function features(p: Protocol, asOf: string): Vec {
  const age = ageYears(p, asOf) ?? 2;
  const change = Math.max(-50, Math.min(50, p.change_7d ?? 0));
  return [1, Math.log10(Math.max(1, p.tvl_usd)), change / 10, Math.log1p(age), Math.log1p(p.chains.length)];
}

function ridgeFit(X: Vec[], y: Vec, lambda = 1): Vec {
  const n = X[0].length;
  const A: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const b: Vec = new Array(n).fill(0);
  for (let k = 0; k < X.length; k++) {
    for (let i = 0; i < n; i++) {
      b[i] += X[k][i] * y[k];
      for (let j = 0; j < n; j++) A[i][j] += X[k][i] * X[k][j];
    }
  }
  for (let i = 1; i < n; i++) A[i][i] += lambda;
  // Gauss-Jordan with partial pivoting.
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[piv][i])) piv = r;
    [A[i], A[piv]] = [A[piv], A[i]];
    [b[i], b[piv]] = [b[piv], b[i]];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = A[r][i] / A[i][i];
      for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  return b.map((v, i) => v / A[i][i]);
}

const dot = (w: Vec, x: Vec): number => w.reduce((s, wi, i) => s + wi * x[i], 0);

interface ErrorStats { n: number; medianFactor: number; rmseLog10: number }

function errorStats(pairs: Array<[number, number]>): ErrorStats {
  const errs = pairs.map(([p, a]) => Math.abs(p - a)).sort((x, y) => x - y);
  const med = errs[Math.floor(errs.length / 2)] ?? 0;
  const rmse = Math.sqrt(pairs.reduce((s, [p, a]) => s + (p - a) ** 2, 0) / Math.max(1, pairs.length));
  return { n: pairs.length, medianFactor: 10 ** med, rmseLog10: rmse };
}

// ---------- launch-odds model (hazard form) ----------
//
// Token presence rises with age because launches accumulate; that does NOT
// mean an old protocol that still records no token is likely to launch next.
// So odds are a 12-month hazard: per category, fit lambda in
//   P(records a token by age a) = 1 - exp(-lambda * a)
// by grid search on Brier score, shrink lambda toward the global rate, then
// discount for survivorship — a protocol that has gone years without
// launching is likelier a low-hazard type: odds12 = 1 - exp(-lambda/(1+0.25a)).

interface OddsModel {
  globalLambda: number;
  lambdaByCategory: Map<string, number>;
  baseRate: number;
}

function fitLambda(rows: Protocol[], asOf: string): number {
  let bestLambda = 0.3;
  let bestBrier = Infinity;
  for (let lambda = 0.02; lambda < 3; lambda *= 1.05) {
    let brier = 0;
    for (const p of rows) {
      const pred = 1 - Math.exp(-lambda * (ageYears(p, asOf) ?? 2));
      brier += (pred - (hasToken(p) ? 1 : 0)) ** 2;
    }
    brier /= Math.max(1, rows.length);
    if (brier < bestBrier) { bestBrier = brier; bestLambda = lambda; }
  }
  return bestLambda;
}

function fitOdds(train: Protocol[], asOf: string): OddsModel {
  const globalLambda = fitLambda(train, asOf);
  const byCat = new Map<string, Protocol[]>();
  for (const p of train) {
    const k = p.category ?? 'Uncategorized';
    if (!byCat.has(k)) byCat.set(k, []);
    byCat.get(k)!.push(p);
  }
  const lambdaByCategory = new Map<string, number>();
  for (const [k, rows] of byCat) {
    lambdaByCategory.set(k, (fitLambda(rows, asOf) * rows.length + globalLambda * 20) / (rows.length + 20));
  }
  return {
    globalLambda, lambdaByCategory,
    baseRate: train.filter(hasToken).length / Math.max(1, train.length),
  };
}

// 12-month launch odds for a protocol that records no token yet.
function oddsOf(model: OddsModel, p: Protocol, asOf: string): number {
  const lambda = model.lambdaByCategory.get(p.category ?? 'Uncategorized') ?? model.globalLambda;
  const age = ageYears(p, asOf) ?? 2;
  return Math.min(0.85, Math.max(0.02, 1 - Math.exp(-lambda / (1 + 0.25 * age))));
}

// Presence prediction, used only to grade the hazard fit out of sample.
function presenceOf(model: OddsModel, p: Protocol, asOf: string): number {
  const lambda = model.lambdaByCategory.get(p.category ?? 'Uncategorized') ?? model.globalLambda;
  return 1 - Math.exp(-lambda * (ageYears(p, asOf) ?? 2));
}

// ---------- lanes: every protocol accounted for ----------

const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export type Lane = 'watchlist' | 'pretoken' | 'excluded' | 'traded';

function laneOf(p: Protocol, watchlist: Set<string>): { lane: Lane; reason: string } {
  if (watchlist.has(p.slug)) return { lane: 'watchlist', reason: 'House watchlist: at/above the $50M floor, records no token, not a wrapped/staked/bridged product.' };
  if (hasToken(p)) return { lane: 'traded', reason: 'Already records a token; shown at its recorded market cap, never ranked as pre-token.' };
  if (p.category && EXCLUDED_CATEGORIES.has(p.category)) return { lane: 'excluded', reason: `${p.category}: a wrapped, staked, bridged or exchange product of a token that already trades.` };
  if (WRAPPED_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name)) return { lane: 'excluded', reason: 'Name marks it as a wrapped/staked product or an exchange product.' };
  if (VERSION_SUFFIX.test(p.name)) return { lane: 'excluded', reason: 'Versioned deployment of an earlier protocol; any launch belongs to the parent.' };
  return { lane: 'pretoken', reason: 'Records no token and is not a wrapped/staked/bridged product; below the watchlist floor or outside its rule.' };
}

// ---------- costed farm plans ----------

const CHAIN_GAS_USD: Record<string, number> = {
  Ethereum: 14, Solana: 0.05, Base: 0.4, Arbitrum: 0.6, Optimism: 0.5, Polygon: 0.3,
  'BNB Chain': 0.5, Avalanche: 0.8, Tron: 1.2, Bitcoin: 6, Sui: 0.1, Aptos: 0.1,
  Hyperliquid: 0.2, Berachain: 0.4, Monad: 0.2, Starknet: 0.6, zkSync: 0.5, Linea: 0.5,
};

const CATEGORY_ACTION: Record<string, { verb: string; hours: number }> = {
  Dexs: { verb: 'swap through its pools and provide liquidity in its two deepest pairs', hours: 5 },
  Lending: { verb: 'supply collateral, borrow against it, and loop once at a safe health factor', hours: 4 },
  Yield: { verb: 'deposit into its main vault and let the position season', hours: 3 },
  'Yield Aggregator': { verb: 'deposit into its flagship strategy vault and compound weekly', hours: 3 },
  Derivatives: { verb: 'trade modest size on its main market and keep open interest across weeks', hours: 8 },
  Bridge: { verb: 'bridge in and out on its canonical routes in both directions', hours: 3 },
  'Risk Curators': { verb: 'deposit into a curated vault and hold through a full rate cycle', hours: 3 },
  RWA: { verb: 'hold its tokenized asset position and complete any KYC the issuer requires', hours: 4 },
  'Onchain Capital Allocator': { verb: 'allocate to its flagship pool and rebalance monthly', hours: 4 },
  'Liquid Staking': { verb: 'stake through it and use the receipt token in one partner protocol', hours: 3 },
  'Basis Trading': { verb: 'run its delta-neutral basis position at modest size', hours: 6 },
  'Prediction Market': { verb: 'trade small positions across several resolved markets', hours: 6 },
};

const REFERENCE_CAPITAL = 2500; // USD, the stated reference farmer
const PARTICIPATION_OF_TVL = 0.04; // share of TVL assumed to be farming capital
const ALLOC_POOL_SHARE = 0.05; // share of launch value assumed allocated to farmers

export interface FarmPlan {
  verdict: 'farm' | 'thin' | 'skip';
  capitalUsd: number;
  gasUsd: number;
  hours: number;
  grossEvUsd: number;
  netUsd: number;
  netPerHourUsd: number;
  steps: string[];
}

const fmtUsd = (v: number): string =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${v.toFixed(0)}`;

function farmPlan(p: Protocol, lane: Lane, odds: number, valueUsd: number, evUsd: number): FarmPlan {
  const action = CATEGORY_ACTION[p.category ?? ''] ?? { verb: 'use its core product with real size and keep the position seasoned', hours: 4 };
  const chain = p.chains.slice().sort((a, b) => (CHAIN_GAS_USD[a] ?? 2) - (CHAIN_GAS_USD[b] ?? 2))[0] ?? 'Ethereum';
  const gasPerTx = CHAIN_GAS_USD[chain] ?? 2;
  const txCount = 14;
  const gasUsd = Math.round(gasPerTx * txCount * 100) / 100;
  const hours = action.hours;
  const pool = Math.max(750_000, p.tvl_usd * PARTICIPATION_OF_TVL);
  const share = REFERENCE_CAPITAL / (REFERENCE_CAPITAL + pool);
  const grossEvUsd = lane === 'traded' ? 0 : evUsd * ALLOC_POOL_SHARE * share;
  const netUsd = grossEvUsd - gasUsd;
  const netPerHourUsd = netUsd / hours;
  const verdict: FarmPlan['verdict'] =
    lane === 'excluded' || lane === 'traded' || odds < 0.08 || netPerHourUsd < 12 ? 'skip'
    : netPerHourUsd >= 50 ? 'farm' : 'thin';
  const pct = Math.round(odds * 100);
  const steps = lane === 'traded'
    ? [
        `Token already trades (${p.symbol ?? 'recorded'}); there is no pre-launch farm here — treat any position as a market trade, not an airdrop claim.`,
        `If you hold it anyway, size from the recorded market cap (${fmtUsd(p.mcap_usd ?? valueUsd)}) and TVL (${fmtUsd(p.tvl_usd)}), and stake or LP only where the yield covers impermanent loss.`,
        `Budget about ${hours} hours and ${fmtUsd(gasUsd)} of gas on ${chain} to enter, monitor and exit; re-check the position weekly against TVL trend.`,
      ]
    : [
        `Verdict ${verdict.toUpperCase()}: fitted launch value ${fmtUsd(valueUsd)} x ${pct}% launch odds = ${fmtUsd(evUsd)} expected value; a ${fmtUsd(REFERENCE_CAPITAL)} farmer nets about ${fmtUsd(netUsd)} (${fmtUsd(netPerHourUsd)}/hour) after gas.`,
        `Bridge ${fmtUsd(REFERENCE_CAPITAL)} to ${chain} (cheapest of its ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}; about ${fmtUsd(gasPerTx)} gas per transaction) and keep a separate wallet for this protocol only.`,
        `Core activity: ${action.verb}. Spread it over at least 4 separate weeks — one-day bursts are the first thing sybil filters cut.`,
        `Keep the position live and seasoned: top up or rebalance monthly, and leave a small balance in place between sessions instead of withdrawing to zero.`,
        `Costs, stated plainly: about ${txCount} transactions, ${fmtUsd(gasUsd)} total gas, ${hours} hours of attention across the campaign; capital stays at risk in the protocol the whole time.`,
        `Exit rule: stop adding if TVL falls 40% from ${fmtUsd(p.tvl_usd)} or the 7-day change stays below -15% for two checks; if a token launches, claim in the first window and sell into strength.`,
      ];
  return { verdict, capitalUsd: REFERENCE_CAPITAL, gasUsd, hours, grossEvUsd, netUsd, netPerHourUsd, steps };
}

// ---------- the radar ----------

export interface Row {
  slug: string; name: string; category: string; chains: string[];
  tvlUsd: number; change7d: number | null; ageYears: number | null;
  lane: Lane; laneReason: string; watchlist: boolean;
  fittedValueUsd: number; odds: number; impliedValueUsd: number;
  mcapUsd: number | null; symbol: string | null;
  farm: FarmPlan; rank: number; pretokenRank: number | null;
}

export interface Validation {
  comps: number;
  weights: number[];
  loo: ErrorStats;
  heldOut: ErrorStats[];
  walkForward: ErrorStats & { trainUntil: string };
  placebo: ErrorStats;
  baselineMedianRatio: ErrorStats;
  baselineHandMultiple: ErrorStats;
  oddsBrier: number;
  oddsBrierBase: number;
}

export interface Radar {
  asOf: string; source: string; floorUsd: number;
  total: number; watchlistCount: number;
  laneCounts: Record<Lane, number>;
  verdictCounts: Record<string, number>;
  validation: Validation;
  integrity: string[];
  rows: Row[];
}

function validate(comps: Protocol[], all: Protocol[], asOf: string, weights: Vec): Validation {
  const X = comps.map((p) => features(p, asOf));
  const y = comps.map((p) => Math.log10(p.mcap_usd!));
  // Leave-one-out: every comp predicted by a fit that never saw it.
  const looPairs: Array<[number, number]> = comps.map((p, i) => {
    const w = ridgeFit(X.filter((_, k) => k !== i), y.filter((_, k) => k !== i));
    return [dot(w, X[i]), y[i]];
  });
  // Two held-out splits by slug hash (70/30), different salts.
  const heldOut = ['a', 'b'].map((salt) => {
    const train = comps.filter((p) => hashOf(salt + p.slug) % 10 < 7);
    const test = comps.filter((p) => hashOf(salt + p.slug) % 10 >= 7);
    const w = ridgeFit(train.map((p) => features(p, asOf)), train.map((p) => Math.log10(p.mcap_usd!)));
    return errorStats(test.map((p) => [dot(w, features(p, asOf)), Math.log10(p.mcap_usd!)]));
  });
  // Walk-forward: train on the oldest-listed 70% of comps, test on the newest.
  const dated = comps.filter((p) => p.listed_at).sort((a, b) => a.listed_at!.localeCompare(b.listed_at!));
  const cut = Math.floor(dated.length * 0.7);
  const wfTrain = dated.slice(0, cut);
  const wfTest = dated.slice(cut);
  const wfW = ridgeFit(wfTrain.map((p) => features(p, asOf)), wfTrain.map((p) => Math.log10(p.mcap_usd!)));
  const walkForward = {
    ...errorStats(wfTest.map((p) => [dot(wfW, features(p, asOf)), Math.log10(p.mcap_usd!)])),
    trainUntil: wfTrain[wfTrain.length - 1]?.listed_at ?? '',
  };
  // Placebo: same fit, shuffled targets — must be clearly worse.
  const rand = lcg(7);
  const shuffled = y.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const placeboW = ridgeFit(X, shuffled);
  const placebo = errorStats(comps.map((p, i) => [dot(placeboW, X[i]), y[i]]));
  // Baselines a reader could write by hand.
  const ratios = comps.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
  const medianRatio = ratios[Math.floor(ratios.length / 2)];
  const baselineMedianRatio = errorStats(comps.map((p, i) => [Math.log10(medianRatio * p.tvl_usd), y[i]]));
  const baselineHandMultiple = errorStats(comps.map((p, i) => {
    const t = Math.log10(p.tvl_usd);
    const f = 0.28 + 0.27 * Math.max(0, Math.min(1, (t - 7) / 3));
    return [Math.log10(f * p.tvl_usd), y[i]];
  }));
  // Odds model Brier score on a held-out split vs the base rate alone.
  const train = all.filter((p) => hashOf('a' + p.slug) % 10 < 7);
  const test = all.filter((p) => hashOf('a' + p.slug) % 10 >= 7);
  const oddsModel = fitOdds(train, asOf);
  const brier = (f: (p: Protocol) => number): number =>
    test.reduce((s, p) => s + (f(p) - (hasToken(p) ? 1 : 0)) ** 2, 0) / Math.max(1, test.length);
  return {
    comps: comps.length, weights, loo: errorStats(looPairs), heldOut, walkForward,
    placebo, baselineMedianRatio, baselineHandMultiple,
    oddsBrier: brier((p) => presenceOf(oddsModel, p, asOf)),
    oddsBrierBase: brier(() => oddsModel.baseRate),
  };
}

export function buildRadar(snapshot: Snapshot): Radar {
  const { as_of: asOf, protocols, watchlist } = snapshot;
  const watchSet = new Set(watchlist);
  const comps = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const weights = ridgeFit(comps.map((p) => features(p, asOf)), comps.map((p) => Math.log10(p.mcap_usd!)));
  const oddsModel = fitOdds(protocols, asOf);
  const validation = validate(comps, protocols, asOf, weights);

  const rows: Row[] = protocols.map((p) => {
    const { lane, reason } = laneOf(p, watchSet);
    const fitted = 10 ** dot(weights, features(p, asOf));
    const odds = lane === 'traded' ? 1 : oddsOf(oddsModel, p, asOf);
    const implied = lane === 'traded' && p.mcap_usd ? p.mcap_usd : fitted * odds;
    return {
      slug: p.slug, name: p.name, category: p.category ?? 'Uncategorized', chains: p.chains,
      tvlUsd: p.tvl_usd, change7d: p.change_7d, ageYears: ageYears(p, asOf),
      lane, laneReason: reason, watchlist: watchSet.has(p.slug),
      fittedValueUsd: Math.round(fitted), odds, impliedValueUsd: Math.max(1, Math.round(implied)),
      mcapUsd: p.mcap_usd, symbol: p.symbol,
      farm: farmPlan(p, lane, odds, fitted, implied),
      rank: 0, pretokenRank: null,
    };
  });
  rows.sort((a, b) => b.impliedValueUsd - a.impliedValueUsd || a.slug.localeCompare(b.slug));
  rows.forEach((r, i) => { r.rank = i + 1; });
  let pre = 0;
  for (const r of rows) if (r.lane === 'watchlist' || r.lane === 'pretoken') r.pretokenRank = ++pre;

  const laneCounts: Record<Lane, number> = { watchlist: 0, pretoken: 0, excluded: 0, traded: 0 };
  const verdictCounts: Record<string, number> = { farm: 0, thin: 0, skip: 0 };
  for (const r of rows) { laneCounts[r.lane]++; verdictCounts[r.farm.verdict]++; }

  const laneSum = Object.values(laneCounts).reduce((s, v) => s + v, 0);
  const covered = watchlist.every((slug) => rows.some((r) => r.slug === slug));
  const monotonic = rows.every((r, i) => i === 0 || rows[i - 1].impliedValueUsd >= r.impliedValueUsd);
  const stepsOk = rows.every((r) => r.farm.steps.length >= 3 && r.farm.steps.length <= 12
    && r.farm.steps.every((s) => s.trim().length >= 20 && s.trim().length <= 600));
  const integrity = [
    `${laneSum} of ${protocols.length} protocols accounted for in lanes (${laneCounts.watchlist} watchlist + ${laneCounts.pretoken} pre-token + ${laneCounts.excluded} excluded-type + ${laneCounts.traded} already traded)`,
    covered ? `watchlist coverage ${watchlist.length}/${watchlist.length}` : 'WATCHLIST COVERAGE BROKEN',
    monotonic ? 'board ranks monotonic in implied value' : 'BOARD NOT MONOTONIC',
    stepsOk ? 'every farm plan 3-12 steps, each 20-600 chars' : 'FARM STEP RULE BROKEN',
    `value model fitted on ${validation.comps} traded comps; LOO median error x${validation.loo.medianFactor.toFixed(2)} vs x${validation.baselineHandMultiple.medianFactor.toFixed(2)} hand multiple`,
  ];

  return {
    asOf, source: snapshot.source, floorUsd: snapshot.floor_usd,
    total: protocols.length, watchlistCount: watchlist.length,
    laneCounts, verdictCounts, validation, integrity, rows,
  };
}

export function boardRows(radar: Radar): unknown[] {
  return radar.rows.map((r) => ({
    slug: r.slug, name: r.name, rank: r.rank,
    implied_value_usd: r.impliedValueUsd, farm_steps: r.farm.steps,
  }));
}

export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
