// Data for Bonds, Knot, Currents, Ebb, Lantern and Crew (add-ons).
// Same shapes in dummy and live mode (R10). Live mode reads the contracts named in ADDONS_JSON; without an
// address the page says the add-on is not on this chain. Lease names, tiers and bands come from the Line.
import "server-only";
import { erc20Abi, type Address } from "viem";
import {
  moreAddonFixtures as F, bondMarketAbi, knotDeskAbi, yieldRouterAbi, tideHedgeAbi, lanternStakeAbi, agentEquityAbi, oracleRouterAbi, anchorVaultAbi,
  type Bonds, type Bond, type Knot, type KnotLine, type KnotLoan, type YieldRoute, type Hedge, type HedgeMarket, type LanternStakeView, type Equity, type EquityRound, type LeaseSummary,
} from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { addonAddresses, rpc, CHAIN_ID } from "./data";

/** At most this many bonds, loans or rounds are read, newest first, so a busy contract can't stall a page. */
const MAX_ROWS = 40;
const S = (v: unknown) => (v as bigint).toString();
const iso = (t: unknown) => (Number(t) ? new Date(Number(t) * 1000).toISOString() : null);

type Read = (functionName: string, args?: unknown[]) => Promise<unknown>;
const reader = (address: Address, abi: unknown): Read => (functionName, args = []) =>
  rpc().readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never });

async function lineMap(): Promise<Map<string, LeaseSummary>> {
  const d = await data();
  return new Map((await d.line({ graveyard: true })).map((l) => [l.leaseId, l]));
}

/** Name, tier, band and status of a Lease from the Line, or plain placeholders for one the Line doesn't show. */
function ref(m: Map<string, LeaseSummary>, leaseId: string) {
  const l = m.get(leaseId);
  return l ? { name: l.name, tier: l.tier, band: l.band, status: l.status } : { name: `Lease ${leaseId}`, tier: 0, band: "slack" as const, status: "unknown" };
}

const ids = (count: bigint) => {
  const n = Number(count);
  return Array.from({ length: Math.min(n, MAX_ROWS) }, (_, i) => BigInt(n - 1 - i));
};

// ---------- Bonds ----------

const BOND_STATES = ["cancelled", "sale", "active", "repaid", "defaulted", "cancelled"] as const;

export async function bonds(): Promise<Bonds> {
  const m = await lineMap();
  if (DATA_MODE === "dummy") return { ...F.bonds, bonds: F.bonds.bonds.map((b) => ({ ...b, ...ref(m, b.leaseId) })) };
  const addr = addonAddresses().BondMarket;
  const base: Bonds = { ...F.bonds, available: false, chainId: CHAIN_ID, address: null, maxFace: "0", bonds: [] };
  if (!addr) return base;
  const r = reader(addr, bondMarketAbi);
  const [tier, coll, maxFace, maxRate, sale, grace, count] = await Promise.all([r("minIssuerTier"), r("collateralBps"), r("maxFace"), r("MAX_RATE_BPS"), r("SALE_WINDOW"), r("GRACE"), r("bondCount")]);
  const rows: Bond[] = await Promise.all(ids(count as bigint).map(async (id) => {
    const b = (await r("bond", [id])) as { leaseId: bigint; face: bigint; rateBps: number; term: bigint; saleEndsAt: bigint; maturity: bigint; sold: bigint; owed: bigint; repaid: bigint; collateral: bigint; pot: bigint; state: number };
    const leaseId = b.leaseId.toString();
    return {
      id: id.toString(), leaseId, ...ref(m, leaseId), face: S(b.face), rateBps: Number(b.rateBps), termSeconds: Number(b.term),
      saleEndsAt: iso(b.saleEndsAt) ?? new Date(0).toISOString(), maturity: iso(b.maturity), sold: S(b.sold), owed: S(b.owed), repaid: S(b.repaid),
      collateral: S(b.collateral), pot: S(b.pot), state: BOND_STATES[Number(b.state)] ?? "cancelled",
    };
  }));
  return {
    ...base, available: true, address: addr, minIssuerTier: Number(tier), collateralBps: Number(coll), maxFace: S(maxFace), maxRateBps: Number(maxRate),
    saleWindowSeconds: Number(sale), graceSeconds: Number(grace), bonds: rows,
  };
}

// ---------- Knot ----------

const LOAN_STATES = ["repaid", "active", "repaid", "defaulted"] as const;

export async function knot(): Promise<Knot> {
  const m = await lineMap();
  if (DATA_MODE === "dummy") {
    return {
      ...F.knot,
      lines: F.knot.lines.map((l) => ({ ...l, lenderName: ref(m, l.lenderLeaseId).name, lenderTier: ref(m, l.lenderLeaseId).tier })),
      loans: F.knot.loans.map((x) => ({ ...x, borrowerName: ref(m, x.borrowerLeaseId).name, borrowerTier: ref(m, x.borrowerLeaseId).tier })),
    };
  }
  const addr = addonAddresses().KnotDesk;
  const base: Knot = { ...F.knot, available: false, chainId: CHAIN_ID, address: null, maxLine: "0", lines: [], loans: [] };
  if (!addr) return base;
  const r = reader(addr, knotDeskAbi);
  const [lenderTier, coll, maxLine, minTerm, maxTerm, grace, fresh, lineCount, loanCount] = await Promise.all([
    r("minLenderTier"), r("minCollateralBps"), r("maxLine"), r("MIN_TERM"), r("MAX_TERM"), r("GRACE"), r("PROOF_FRESH"), r("lineCount"), r("loanCount"),
  ]);
  const lines: KnotLine[] = await Promise.all(ids(lineCount as bigint).map(async (id) => {
    const l = (await r("line", [id])) as { lenderLeaseId: bigint; available: bigint; lent: bigint; rateBps: number; maxTerm: bigint; minBorrowerTier: number; collateralBps: number; closed: boolean };
    const lid = l.lenderLeaseId.toString();
    return {
      id: id.toString(), lenderLeaseId: lid, lenderName: ref(m, lid).name, lenderTier: ref(m, lid).tier, available: S(l.available), lent: S(l.lent),
      rateBps: Number(l.rateBps), maxTermSeconds: Number(l.maxTerm), minBorrowerTier: Number(l.minBorrowerTier), collateralBps: Number(l.collateralBps), closed: l.closed,
    };
  }));
  const loans: KnotLoan[] = await Promise.all(ids(loanCount as bigint).map(async (id) => {
    const [x, owed] = (await Promise.all([r("loan", [id]), r("owedNow", [id])])) as [
      { lineId: bigint; borrowerLeaseId: bigint; principal: bigint; collateral: bigint; rateBps: number; start: bigint; maturity: bigint; state: number },
      bigint,
    ];
    const bid = x.borrowerLeaseId.toString();
    return {
      id: id.toString(), lineId: x.lineId.toString(), borrowerLeaseId: bid, borrowerName: ref(m, bid).name, borrowerTier: ref(m, bid).tier,
      principal: S(x.principal), collateral: S(x.collateral), rateBps: Number(x.rateBps), start: iso(x.start) ?? new Date(0).toISOString(),
      maturity: iso(x.maturity) ?? new Date(0).toISOString(), owedNow: S(owed), state: LOAN_STATES[Number(x.state)] ?? "repaid",
    };
  }));
  return {
    ...base, available: true, address: addr, minLenderTier: Number(lenderTier), minCollateralBps: Number(coll), maxLine: S(maxLine),
    minTermSeconds: Number(minTerm), maxTermSeconds: Number(maxTerm), graceSeconds: Number(grace), proofFreshSeconds: Number(fresh), lines, loans,
  };
}

// ---------- Currents ----------

const rateAbi = [
  { type: "function", name: "rateWad", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "reserve", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "currentRateWad", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;
const MODES = ["hold", "out", "back"] as const;

export async function yieldRoute(): Promise<YieldRoute> {
  const d = await data();
  const vault = await d.vault();
  if (DATA_MODE === "dummy") return F.yieldRoute;
  const addr = addonAddresses().YieldRouter;
  const base: YieldRoute = {
    ...F.yieldRoute, available: false, chainId: CHAIN_ID, address: null, strategyAddress: null, strategyName: "", strategyRateWad: "0", strategyReserve: null, cap: "0",
    anchorValue: "0", strategyValue: "0", totalValue: "0", liquidNow: "0", vaultUtilizationWad: vault.utilizationWad, vaultLenderRateWad: vault.lenderRateWad, lastRebalance: null,
  };
  if (!addr) return base;
  const r = reader(addr, yieldRouterAbi);
  const [strategy, maxBps, low, high, cap, av, sv, tv, px, mode, liquid, last, vaultAddr] = await Promise.all([
    r("strategy"), r("maxStrategyBps"), r("lowUtilWad"), r("highUtilWad"), r("cap"), r("anchorValue"), r("strategyValue"), r("totalValue"),
    r("sharePriceWad"), r("mode"), r("liquidNow"), r("lastRebalance"), r("vault"),
  ]);
  const st = strategy as Address;
  const [name, rate, reserve, util] = await Promise.all([
    rpc().readContract({ address: st, abi: erc20Abi, functionName: "name" }).catch(() => "Strategy"),
    rpc().readContract({ address: st, abi: rateAbi, functionName: "rateWad" }).catch(() => 0n),
    // The reserve left after the yield already owed: zero when currentRateWad says the strategy pays nothing now.
    Promise.all([
      rpc().readContract({ address: st, abi: rateAbi, functionName: "reserve" }),
      rpc().readContract({ address: st, abi: rateAbi, functionName: "currentRateWad" }).catch(() => null),
    ]).then(([r, now]) => (now === 0n ? 0n : r)).catch(() => null),
    rpc().readContract({ address: vaultAddr as Address, abi: anchorVaultAbi, functionName: "utilizationWad" }).catch(() => BigInt(vault.utilizationWad)),
  ]);
  return {
    ...base, available: true, address: addr, strategyAddress: st, strategyName: String(name), strategyRateWad: S(rate), strategyReserve: reserve === null ? null : S(reserve), maxStrategyBps: Number(maxBps),
    lowUtilWad: S(low), highUtilWad: S(high), cap: S(cap), anchorValue: S(av), strategyValue: S(sv), totalValue: S(tv), sharePriceWad: S(px),
    mode: MODES[Number(mode)] ?? "hold", liquidNow: S(liquid), vaultUtilizationWad: S(util), lastRebalance: iso(last),
  };
}

// ---------- Ebb ----------

export async function hedge(): Promise<Hedge> {
  const d = await data();
  if (DATA_MODE === "dummy") {
    const sys = await d.system();
    const s = sys.session;
    return { ...F.hedge, tradable: !s.calendarStale && !s.emergencyClosed && s.state !== "CLOSED" };
  }
  const addr = addonAddresses().TideHedge;
  const base: Hedge = { ...F.hedge, available: false, chainId: CHAIN_ID, address: null, lpCap: "0", poolAssets: "0", freeLiquidity: "0", totalReserved: "0", totalMargin: "0", lpValue: "0", tradable: false, markets: [] };
  if (!addr) return base;
  const r = reader(addr, tideHedgeAbi);
  const [assets, oracle, lev, fee, spread, carry, maint, liq, gainCap, oi, lpCap, pool, free, reserved, margin, lpValue, tradable] = await Promise.all([
    r("assets"), r("oracle"), r("maxLeverage"), r("feeBps"), r("spreadBps"), r("carryBps"), r("maintBps"), r("liqFeeBps"), r("profitCapBps"), r("maxOiBps"),
    r("lpCap"), r("poolAssets"), r("freeLiquidity"), r("totalReserved"), r("totalMargin"), r("lpValue"), r("tradable"),
  ]);
  const known = new Map((await d.assets()).map((a) => [a.address.toLowerCase(), a.ticker]));
  const markets: HedgeMarket[] = await Promise.all((assets as Address[]).map(async (a) => {
    const [px, longs, shorts, sym] = await Promise.all([
      rpc().readContract({ address: oracle as Address, abi: oracleRouterAbi, functionName: "getPrice", args: [a] }).catch(() => [0n, true, 0n] as const),
      r("longs", [a]), r("shorts", [a]),
      rpc().readContract({ address: a, abi: erc20Abi, functionName: "symbol" }).catch(() => "?"),
    ]);
    const [priceWad, stale] = px as readonly [bigint, boolean, bigint];
    const [ls, ln] = longs as readonly [bigint, bigint];
    const [ss, sn] = shorts as readonly [bigint, bigint];
    const ticker = known.get(a.toLowerCase()) ?? String(sym).replace(/^MOCK_/, "");
    return { asset: a, ticker, priceWad: S(priceWad), stale, longSize: S(ls), longNotional: S(ln), shortSize: S(ss), shortNotional: S(sn) };
  }));
  return {
    ...base, available: true, address: addr, maxLeverage: Number(lev), feeBps: Number(fee), spreadBps: Number(spread), carryBps: Number(carry), maintBps: Number(maint),
    liqFeeBps: Number(liq), profitCapBps: Number(gainCap), maxOiBps: Number(oi), lpCap: S(lpCap), poolAssets: S(pool), freeLiquidity: S(free),
    totalReserved: S(reserved), totalMargin: S(margin), lpValue: S(lpValue), tradable: tradable as boolean, markets,
  };
}

// ---------- Lantern ----------

export async function lanternStake(): Promise<LanternStakeView> {
  const d = await data();
  const sys = await d.system();
  if (DATA_MODE === "dummy") return { ...F.lanternStake, threshold: sys.lantern.threshold };
  const addr = addonAddresses().LanternStake;
  const base: LanternStakeView = { ...F.lanternStake, available: false, chainId: CHAIN_ID, address: null, maxStakePerMember: "0", members: [], totalStaked: "0", threshold: sys.lantern.threshold };
  if (!addr) return base;
  const r = reader(addr, lanternStakeAbi);
  const [maxStake, win, cool, slash, bounty, total] = await Promise.all([r("maxStakePerMember"), r("SHARE_WINDOW"), r("EXIT_COOLDOWN"), r("SLASH_BPS"), r("BOUNTY_BPS"), r("totalStaked")]);
  const members = await Promise.all([0, 1, 2, 3, 4].map(async (i) => {
    const [p, account] = (await Promise.all([r("pool", [i]), r("memberAccount", [i])])) as [{ assets: bigint; units: bigint; stakers: number; faults: number; slashed: bigint; rewarded: bigint }, Address];
    return { index: i, account, assets: S(p.assets), units: S(p.units), stakers: Number(p.stakers), faults: Number(p.faults), slashed: S(p.slashed), rewarded: S(p.rewarded) };
  }));
  return {
    ...base, available: true, address: addr, maxStakePerMember: S(maxStake), shareWindowSeconds: Number(win), exitCooldownSeconds: Number(cool),
    slashBps: Number(slash), bountyBps: Number(bounty), members, totalStaked: S(total),
  };
}

// ---------- Crew ----------

const ROUND_STATES = ["cancelled", "sale", "live", "cancelled"] as const;

export async function equity(): Promise<Equity> {
  const m = await lineMap();
  if (DATA_MODE === "dummy") return { ...F.equity, rounds: F.equity.rounds.map((x) => ({ ...x, ...ref(m, x.leaseId) })) };
  const addr = addonAddresses().AgentEquity;
  const base: Equity = { ...F.equity, available: false, chainId: CHAIN_ID, address: null, maxRaise: "0", rounds: [] };
  if (!addr) return base;
  const r = reader(addr, agentEquityAbi);
  const [tier, maxRaise, maxPledge, sale, count] = await Promise.all([r("minTier"), r("maxRaise"), r("MAX_PLEDGE_BPS"), r("SALE_WINDOW"), r("roundCount")]);
  const rounds: EquityRound[] = await Promise.all(ids(count as bigint).map(async (id) => {
    const [x, back] = (await Promise.all([r("round", [id]), r("paidBackBps", [id])])) as [
      { leaseId: bigint; cap: bigint; raised: bigint; pledgeBps: number; saleEndsAt: bigint; term: bigint; liveAt: bigint; endsAt: bigint; distributed: bigint; state: number },
      bigint,
    ];
    const leaseId = x.leaseId.toString();
    return {
      id: id.toString(), leaseId, ...ref(m, leaseId), cap: S(x.cap), raised: S(x.raised), pledgeBps: Number(x.pledgeBps), termSeconds: Number(x.term),
      saleEndsAt: iso(x.saleEndsAt) ?? new Date(0).toISOString(), liveAt: iso(x.liveAt), endsAt: iso(x.endsAt), distributed: S(x.distributed),
      paidBackBps: Number(back), state: ROUND_STATES[Number(x.state)] ?? "cancelled",
    };
  }));
  return { ...base, available: true, address: addr, minTier: Number(tier), maxRaise: S(maxRaise), maxPledgeBps: Number(maxPledge), saleWindowSeconds: Number(sale), rounds };
}
