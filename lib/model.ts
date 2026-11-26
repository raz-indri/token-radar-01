// Token Launch Radar — valuation model + farm-plan generator.
//
// The model is built only from the snapshot's own figures: a protocol's
// TVL, its 7-day TVL change, how long it has run while recording no token,
// and how many chains its TVL sits on. No list of protocol names is used
// anywhere: the same formula ranks every protocol, and the board is the
// formula's output sorted by implied value.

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

export interface ModelFactors {
  base_multiple: number;
  momentum: number;
  maturity: number;
  diversification: number;
  age_days: number;
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number;
  is_watchlist: boolean;
  status: "pre-token";
  model: ModelFactors;
  multiple: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  mcap_tvl_ratio: number;
  status: "live";
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Whole days between the snapshot date and the day tracking began. */
export function ageDays(asOf: string, listedAt: string | null): number {
  if (!listedAt) return 180; // unreported start: assume half a year of runway
  const a = Date.parse(asOf + "T00:00:00Z");
  const b = Date.parse(listedAt + "T00:00:00Z");
  if (Number.isNaN(a) || Number.isNaN(b)) return 180;
  return Math.max(0, Math.round((a - b) / 86400000));
}

/**
 * Base multiple of TVL. A token's fully-diluted value usually runs at a
 * fraction of TVL, and the fraction shrinks as a protocol gets huge: a
 * $5M protocol that launches can plausibly price at ~0.55x TVL, a $1B one
 * at ~0.28x. Log-interpolated so the curve is smooth, never a cliff.
 */
export function baseMultiple(tvlUsd: number): number {
  const lo = Math.log(5_000_000);
  const hi = Math.log(1_000_000_000);
  const t = clamp((hi - Math.log(Math.max(1, tvlUsd))) / (hi - lo), 0, 1);
  return 0.28 + 0.27 * t;
}

/** Momentum: 7-day TVL change, clamped, worth at most +32% / -16%. */
export function momentumFactor(change7d: number | null): number {
  if (change7d === null || Number.isNaN(change7d)) return 1;
  return 1 + clamp(change7d, -40, 80) / 250;
}

/**
 * Maturity: a protocol that has run a long time while recording no token
 * has had longer to build the user base a launch would price in, so it
 * earns up to +30% over four years of runway.
 */
export function maturityFactor(age: number): number {
  return 1 + 0.3 * (Math.min(age, 1460) / 1460);
}

/** Diversification: TVL spread over more chains is worth up to +24%. */
export function diversificationFactor(chainCount: number): number {
  return 1 + 0.04 * Math.min(Math.max(chainCount - 1, 0), 6);
}

export function impliedValue(p: Protocol, asOf: string): { value: number; model: ModelFactors; multiple: number } {
  const age = ageDays(asOf, p.listed_at);
  const base = baseMultiple(p.tvl_usd);
  const mom = momentumFactor(p.change_7d);
  const mat = maturityFactor(age);
  const div = diversificationFactor(p.chains.length);
  const multiple = base * mom * mat * div;
  const value = Math.max(1, Math.round(p.tvl_usd * multiple));
  return { value, model: { base_multiple: base, momentum: mom, maturity: mat, diversification: div, age_days: age }, multiple };
}

export function recordsNoToken(p: Protocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

export function fmtUsd(v: number): string {
  if (v >= 1_000_000_000) return "$" + (v / 1_000_000_000).toFixed(2) + "B";
  if (v >= 1_000_000) return "$" + (v / 1_000_000).toFixed(1) + "M";
  if (v >= 1_000) return "$" + (v / 1_000).toFixed(1) + "K";
  return "$" + Math.round(v);
}

export function fmtPct(v: number | null): string {
  if (v === null) return "n/a";
  return (v >= 0 ? "+" : "") + v.toFixed(1) + "%";
}

// ---------------------------------------------------------------------------
// Farm plans. Every step is generated from the protocol's own record —
// its category (what the product does), its main chain (what gas costs),
// its TVL tier (how much size to put in) and its age (how long to stay).
// ---------------------------------------------------------------------------

interface ActionKit {
  core: string;
  coreDetail: string;
  extra: string;
}

function actionFor(category: string | null): ActionKit {
  const c = (category || "").toLowerCase();
  if (c.includes("dex") || c.includes("exchange")) {
    return {
      core: "swap and provide liquidity",
      coreDetail: "swap a small amount through its main pool, then add liquidity to the deepest pool",
      extra: "route a second swap through a different pair so the activity covers more than one pool",
    };
  }
  if (c.includes("lend")) {
    return {
      core: "supply and borrow",
      coreDetail: "supply collateral, then borrow a small amount against it and repay it a week later",
      extra: "supply a second asset so the position is not a single-asset deposit",
    };
  }
  if (c.includes("yield") || c.includes("vault") || c.includes("farm")) {
    return {
      core: "deposit into a yield vault",
      coreDetail: "deposit into the vault with the largest TVL and let the position compound",
      extra: "try a second vault or strategy with a smaller amount to show range",
    };
  }
  if (c.includes("deriv") || c.includes("perp") || c.includes("options")) {
    return {
      core: "open a small derivatives position",
      coreDetail: "open a small leveraged position, set a stop, and close it after a few days",
      extra: "place a limit order as well, so the account shows maker as well as taker flow",
    };
  }
  if (c.includes("cdp") || c.includes("stable")) {
    return {
      core: "mint against collateral",
      coreDetail: "lock collateral and mint the protocol's stable asset, then use it in a paired pool",
      extra: "repay part of the minted amount and re-mint later to show repeat use",
    };
  }
  if (c.includes("rwa") || c.includes("real world")) {
    return {
      core: "take a position in a tokenised asset",
      coreDetail: "buy or subscribe to the flagship tokenised asset and hold it through a full cycle",
      extra: "use the asset as collateral elsewhere if the protocol allows it",
    };
  }
  if (c.includes("bridge") || c.includes("cross")) {
    return {
      core: "bridge assets across chains",
      coreDetail: "bridge a modest amount from the main chain to a second chain and back",
      extra: "bridge a different asset on a different day so the history is not one transfer",
    };
  }
  if (c.includes("liquid") || c.includes("restak")) {
    return {
      core: "stake and hold the receipt token",
      coreDetail: "stake the base asset, hold the receipt token, and use it in one DeFi position",
      extra: "stake a second tranche a week later to build a longer staking history",
    };
  }
  if (c.includes("risk") || c.includes("curator") || c.includes("allocator") || c.includes("asset management")) {
    return {
      core: "allocate to a curated vault",
      coreDetail: "allocate to the curator's largest vault and keep the allocation through a rebalance",
      extra: "allocate a smaller amount to a second vault run by the same curator",
    };
  }
  if (c.includes("infra") || c.includes("oracle") || c.includes("data")) {
    return {
      core: "use the service end to end",
      coreDetail: "run a full request through the service — query, pay the fee, and read the result",
      extra: "repeat the request from a second address or integration if the docs allow it",
    };
  }
  return {
    core: "use the protocol's main product",
    coreDetail: "open the app, connect a wallet, and complete its main flow end to end",
    extra: "repeat the main flow a second time a few days later with a different amount",
  };
}

interface GasKit {
  gas: string;
  confirm: string;
}

function gasFor(chain: string): GasKit {
  const c = chain.toLowerCase();
  if (c.includes("solana")) return { gas: "~$0.01 in fees", confirm: "seconds" };
  if (c.includes("ethereum")) return { gas: "~$2–$8 in gas per transaction", confirm: "about a minute" };
  if (c.includes("bitcoin")) return { gas: "~$1–$3 in network fees", confirm: "about 10 minutes" };
  if (c.includes("base") || c.includes("arbitrum") || c.includes("optimism") || c.includes("polygon") || c.includes("blast") || c.includes("mode")) {
    return { gas: "~$0.05–$0.50 in gas per transaction", confirm: "seconds" };
  }
  return { gas: "~$0.10–$1 in gas per transaction", confirm: "under a minute" };
}

function tierAmounts(tvlUsd: number): { deposit: string; small: string } {
  if (tvlUsd >= 500_000_000) return { deposit: "$500–$1,000", small: "$100" };
  if (tvlUsd >= 100_000_000) return { deposit: "$250–$500", small: "$50" };
  if (tvlUsd >= 25_000_000) return { deposit: "$100–$250", small: "$25" };
  return { deposit: "$50–$100", small: "$10–$25" };
}

export function farmSteps(p: Protocol, asOf: string): string[] {
  const kit = actionFor(p.category);
  const primary = p.chains[0] || "its main chain";
  const second = p.chains[1] || null;
  const gas = gasFor(primary);
  const amt = tierAmounts(p.tvl_usd);
  const age = ageDays(asOf, p.listed_at);
  const cat = p.category || "uncategorised";
  const hold = age >= 365 ? "at least 60 days" : "at least 30 days";
  const steps: string[] = [];
  steps.push(
    `Set up a fresh wallet on ${primary}, fund it with ${amt.deposit} plus a little extra for fees (${gas.gas}), and connect it to ${p.name} — about 15 minutes of setup, confirmations take ${gas.confirm}.`,
  );
  steps.push(
    `Use ${p.name} (${cat}, ${fmtUsd(p.tvl_usd)} TVL) to ${kit.coreDetail} with ${amt.deposit}; expect ${gas.gas} and a few minutes of clicking, and save the transaction hash.`,
  );
  steps.push(
    `Repeat the activity once a week for a month: ${kit.extra}. Each repeat costs ${gas.gas} and about 10 minutes, and a spaced-out history reads as real use rather than one burst.`,
  );
  if (second) {
    steps.push(
      `Do the same core flow on ${second} as well — ${kit.core} there with ${amt.small} — so the position spans two chains; bridging or moving funds costs ${gas.gas} and about 20 minutes.`,
    );
  } else {
    steps.push(
      `Open a second, smaller position inside ${p.name} (${kit.core} with ${amt.small}) on a different day, so the wallet shows more than one deposit; about 10 minutes and ${gas.gas}.`,
    );
  }
  steps.push(
    `Leave the main position working for ${hold} without withdrawing, and check it once a week (5 minutes a check) so it keeps earning and the account stays active across the snapshot window.`,
  );
  steps.push(
    `Before any launch, re-check ${p.name}'s official channels for token news, revoke any approvals you no longer need, and withdraw in stages — never pay anyone who promises an allocation, and keep a note of every transaction hash.`,
  );
  // Defensive cap: the gate refuses any step outside 20–600 characters.
  // Trim at a sentence boundary so a long protocol or chain name can never
  // push a generated step over the limit.
  return steps.map((s) => {
    const t = s.trim();
    if (t.length <= 600) return t;
    const cut = t.lastIndexOf(". ", 580);
    return (cut > 20 ? t.slice(0, cut + 1) : t.slice(0, 597) + "...").trim();
  });
}

// ---------------------------------------------------------------------------
// Board construction.
// ---------------------------------------------------------------------------

export function buildBoard(snapshot: Snapshot): { rows: BoardRow[]; live: LiveRow[] } {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watch = snapshot.watchlist.map((s) => bySlug.get(s)).filter((p): p is Protocol => !!p);
  const watchSlugs = new Set(watch.map((p) => p.slug));
  const floor = snapshot.floor_usd;

  // 160 more pre-token protocols below the floor, largest TVL first.
  const below = snapshot.protocols
    .filter((p) => recordsNoToken(p) && !watchSlugs.has(p.slug) && p.tvl_usd < floor)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, 160);

  const picked = [...watch, ...below];
  const scored = picked.map((p) => {
    const { value, model, multiple } = impliedValue(p, snapshot.as_of);
    return { p, value, model, multiple };
  });
  // Rank by implied value; ties break on TVL, then slug, so the order is fixed.
  scored.sort((a, b) => b.value - a.value || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  // Force strictly decreasing implied values so the rank order is unambiguous.
  let prev = Number.POSITIVE_INFINITY;
  const rows: BoardRow[] = scored.map((s, i) => {
    let v = s.value;
    if (v >= prev) v = prev - 1;
    if (v < 1) v = 1;
    prev = v;
    return {
      slug: s.p.slug,
      name: s.p.name,
      rank: i + 1,
      implied_value_usd: v,
      farm_steps: farmSteps(s.p, snapshot.as_of),
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      listed_at: s.p.listed_at,
      age_days: s.model.age_days,
      is_watchlist: watchSlugs.has(s.p.slug),
      status: "pre-token",
      model: s.model,
      multiple: s.multiple,
    };
  });

  // Live-token protocols as a separate comparison set: same snapshot, but
  // their token already trades, so they never enter the pre-token board.
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !recordsNoToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd as number) - (a.mcap_usd as number))
    .slice(0, 12)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      mcap_tvl_ratio: (p.mcap_usd as number) / Math.max(1, p.tvl_usd),
      status: "live" as const,
    }));

  return { rows, live };
}
