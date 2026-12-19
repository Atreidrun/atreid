// DATA_MODE=live: history from the Ponder tables (schema DATABASE_SCHEMA), live state from contracts via viem.
// Column names are snake_case as Ponder writes them. Reads go through liveCore (batched RPC, short cache).
import "server-only";
import { decodeAbiParameters, type Address } from "viem";
import {
  anchorVaultAbi, shieldedPoolAbi, priceEpochsAbi, riskEngineAbi, marketCalendarAbi, atreidConfigAbi, oracleRouterAbi, creditRegistryAbi, leaseRegistryAbi, lanternRegistryAbi, batchSettlerAbi,
  type System, type Price, type Asset, type Vault, type LeaseSummary, type LeaseDetail, type Batch, type Health, type ReelIn,
} from "@atreid/shared";
import { filterLine, type DataSource, type LineQuery } from "./data";
import { sql, T, O, addrs, read, cached, blockTs, iso, maybe, client, chainId, STATES, BAND, RANGES, tickerOf } from "./liveCore";
import { revealedHistory } from "./revealed";

const RAY = 10n ** 27n;
const WAD = 10n ** 18n;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Summary = LeaseSummary & { owner: string };

// Block the indexer has reached, from Ponder's /status (INDEXER_URL); undefined when it cannot be read.
async function indexerBlock(): Promise<{ number: bigint; timestamp: number } | undefined> {
  const url = process.env.INDEXER_URL;
  if (!url) return undefined;
  try {
    const r = await fetch(`${url}/status`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return undefined;
    const chains = Object.values((await r.json()) as Record<string, { block?: { number?: number | string; timestamp?: number | string } }>);
    const b = chains[0]?.block;
    return b?.number === undefined || b.timestamp === undefined ? undefined : { number: BigInt(b.number), timestamp: Number(b.timestamp) };
  } catch {
    return undefined;
  }
}

// ---------- contract constants and slow-moving state (cached) ----------

const session = () => cached("session", 5_000, () =>
  read<{ state: number; windowClose: bigint; nextOpen: bigint; closedSince: bigint; calendarStale: boolean }>(addrs.MarketCalendar, marketCalendarAbi, "currentSession"));

const assetList = () => cached("assets", 30_000, async (): Promise<Asset[]> => {
  const n = Number(await read<bigint>(addrs.RiskEngine, riskEngineAbi, "assetCount"));
  return Promise.all(Array.from({ length: n }, async (_, i) => {
    const a = await read<Address>(addrs.RiskEngine, riskEngineAbi, "assets", [BigInt(i)]);
    const p = await read<[boolean, number, number, number, number, number, number, number, number, bigint]>(addrs.RiskEngine, riskEngineAbi, "params", [a]);
    return { ticker: tickerOf(i), slot: p[1], address: a, decimals: p[2], enabled: p[0], high: { ltvBps: p[3], ltBps: p[5] }, low: { ltvBps: p[4], ltBps: p[6] }, reelBonusBps: p[7], maxExposureUsd: String(p[9]) };
  }));
});
const tickerByAddress = async () => {
  const m = new Map<string, string>();
  for (const a of await assetList()) m.set(a.address.toLowerCase(), a.ticker);
  return (addr: string | null | undefined) => (addr ? m.get(addr.toLowerCase()) ?? "" : "USDG");
};

const limits = () => cached("limits", 600_000, async () => {
  const [batchSeconds, cap, maxTier, lanternT, lanternN, ...tiers] = await Promise.all([
    read<bigint>(addrs.BatchSettler, batchSettlerAbi, "batchSeconds"),
    read<bigint>(addrs.BatchSettler, batchSettlerAbi, "maxBatchNotionalUsd"),
    read<number>(addrs.CreditRegistry, creditRegistryAbi, "maxReachableTier"),
    read<number>(addrs.LanternRegistry, lanternRegistryAbi, "THRESHOLD"),
    read<number>(addrs.LanternRegistry, lanternRegistryAbi, "MEMBERS"),
    ...[0, 1, 2, 3].map((t) => read<readonly [bigint, number]>(addrs.CreditRegistry, creditRegistryAbi, "tiers", [t])),
  ]);
  return {
    batchSeconds: Number(batchSeconds), maxBatchNotionalUsd: String(cap), maxReachableTier: Number(maxTier),
    creditLineByTier: tiers.map((t) => String(t[0])), premiumBps: tiers.map((t) => Number(t[1])),
    lantern: { threshold: Number(lanternT), members: Number(lanternN) },
  };
});

// ---------- the Line ----------

function summaries(): Promise<Summary[]> {
  return cached("summaries", 5_000, async () => {
    const [rows, writeoffs, lapses] = await Promise.all([
      sql`select l.*, m.name as meta_name, m.tagline as meta_tagline, m.hash as meta_hash, (b.json like '%"logo":"data:image/%') as has_logo
          from ${T("lease")} l left join ${O("lease_metadata")} m on m.lease_id = l.lease_id left join ${O("blob")} b on b.hash = m.hash order by l.lease_id`,
      sql`select lease_id, sum(amount) as total, max(ts) as last from ${T("loan_event")} where kind = 'writeoff' group by lease_id`,
      maybe(sql`select lease_id, count(*)::int as n from ${T("lease_event")} where kind = 'lapsed' group by lease_id`),
    ]);
    const wo = new Map(writeoffs.map((r) => [String(r.lease_id), r]));
    const lp = new Map(lapses.map((r) => [String(r.lease_id), Number(r.n)]));
    return Promise.all(rows.map(async (r) => {
      const id = BigInt(r.lease_id);
      // One batched RPC request carries these reads for every Lease on the page.
      const [debt, line, deadline] = await Promise.all([
        read<bigint>(addrs.AnchorVault, anchorVaultAbi, "debtOf", [id]),
        read<bigint>(addrs.CreditRegistry, creditRegistryAbi, "creditLine", [id]),
        read<bigint>(addrs.LeaseRegistry, leaseRegistryAbi, "deadline", [id]),
      ]);
      const status = r.status as LeaseSummary["status"];
      const w = wo.get(String(id));
      const gone = status === "lapsed" || status === "revealed";
      return {
        leaseId: String(id), name: r.meta_name ?? `Lease ${id}`, tagline: r.meta_tagline ?? "", avatarSeed: `0x${id.toString(16).padStart(16, "0")}`,
        logo: r.has_logo ? `/api/logo/${id}?v=${String(r.meta_hash).slice(2, 10)}` : null,
        tier: r.tier as 0 | 1 | 2 | 3, scoreRange: RANGES[r.tier] ?? "under 400",
        band: gone ? "snapped" : BAND[r.health_band ?? 0],
        status, lastProofAt: iso(r.last_proof_at), deadline: deadline >= 2n ** 63n ? null : iso(deadline),
        debt: String(debt), creditLine: String(line), createdAt: iso(r.created_at)!,
        // LeaseLapsed events once the indexer records them; until then the status tells.
        lapses: lp.get(String(id)) ?? (gone ? 1 : 0),
        graveyardReason: r.graveyard_reason ?? null,
        graveyardAt: iso(r.graveyard_at ?? (r.graveyard_reason && w ? w.last : null)),
        writtenOff: w ? String(w.total) : "0",
        owner: String(r.owner).toLowerCase(),
      } satisfies Summary;
    }));
  });
}
const strip = ({ owner, ...s }: Summary): LeaseSummary => (void owner, s);

async function line(q: LineQuery = {}): Promise<LeaseSummary[]> {
  let all = await summaries();
  if (q.owner) all = all.filter((l) => l.owner === q.owner!.toLowerCase());
  return filterLine(all.map(strip), q);
}

// ---------- one Lease ----------

async function activity(id: bigint, created: string, r: Row | undefined): Promise<LeaseDetail["activity"]> {
  const k = id.toString();
  const tickerOfAddr = await tickerByAddress();
  const [proofs, loans, tiers, reels, flows, events] = await Promise.all([
    sql`select * from ${T("health_proof")} where lease_id = ${k} order by ts`,
    sql`select * from ${T("loan_event")} where lease_id = ${k} order by ts`,
    sql`select * from ${T("tier_event")} where lease_id = ${k} order by block`,
    sql`select * from ${T("reel_in")} where lease_id = ${k} order by ts`,
    sql`select * from ${T("owner_flow")} where lease_id = ${k} and kind = 'withdraw' order by ts`,
    maybe(sql`select * from ${T("lease_event")} where lease_id = ${k} and kind = 'cut' order by ts`),
  ]);
  const tsOf = async (x: Row) => iso(x.ts ?? (await blockTs(x.block)))!;
  const out: LeaseDetail["activity"] = [
    ...(r?.open_tx ? [{ kind: "open" as const, ts: created, block: String(r.open_block), tx: r.open_tx, detail: {} }] : []),
    ...proofs.map((p) => ({ kind: "health" as const, ts: iso(p.ts)!, block: String(p.block), tx: p.tx, detail: { band: BAND[p.band] } })),
    ...loans.map((l) => ({ kind: l.kind as "borrow" | "repay" | "writeoff", ts: iso(l.ts)!, block: String(l.block), tx: l.tx, detail: { amount: String(l.amount) } })),
    ...(await Promise.all(tiers.map(async (t) => ({
      kind: "tier" as const, ts: await tsOf(t), block: String(t.block), tx: t.tx,
      detail: { change: String(t.kind), to: Number(t.to), ...(t.from === null || t.from === undefined ? {} : { from: Number(t.from) }), ...(t.effective_at ? { effectiveAt: iso(t.effective_at)! } : {}) },
    })))),
    ...reels.map((x) => ({ kind: "reel" as const, ts: iso(x.ts)!, block: String(x.block), tx: x.tx, detail: { repaid: String(BigInt(x.usdg_first) + BigInt(x.repaid)), seized: String(x.seized), ticker: tickerOfAddr(x.asset) } })),
    ...flows.map((f) => ({ kind: "withdraw" as const, ts: iso(f.ts)!, block: String(f.block), tx: f.tx, detail: { amount: String(f.amount), ticker: tickerOfAddr(f.asset) } })),
    // Only a cut has its own kind; a new operator after a cut shows as the Lease turning active again.
    ...events.map((e) => ({ kind: "cut" as const, ts: iso(e.ts)!, block: String(e.block), tx: e.tx, detail: {} })),
  ];
  return out.sort((a, b) => a.ts.localeCompare(b.ts) || Number(BigInt(a.block) - BigInt(b.block)));
}

async function lease(idStr: string): Promise<LeaseDetail | null> {
  if (!/^\d+$/.test(idStr)) return null;
  const s = (await summaries()).find((x) => x.leaseId === idStr);
  if (!s) return null;
  const id = BigInt(idStr);
  const [row, meta, proofs] = await Promise.all([
    sql`select * from ${T("lease")} where lease_id = ${idStr}`.then((x) => x[0]),
    sql`select url from ${O("lease_metadata")} where lease_id = ${idStr}`.then((x) => x[0]),
    // The session of a proof is the session of its price epoch: a session change always opens a new epoch.
    sql`select h.ts, h.band, h.price_epoch, e.session_state from ${T("health_proof")} h left join ${T("price_epoch")} e on e.epoch = h.price_epoch where h.lease_id = ${idStr} order by h.ts`,
  ]);
  const [acts, hist] = await Promise.all([activity(id, s.createdAt, row), s.status === "revealed" ? revealedHistory(id) : Promise.resolve(null)]);
  return {
    ...strip(s), url: (meta?.url as string | null | undefined) ?? null, ownerCommit: String(row?.owner_commit ?? "0x"),
    healthProofs: proofs.map((p) => ({ ts: iso(p.ts)!, band: BAND[p.band], epoch: Number(p.price_epoch), session: STATES[p.session_state ?? 0] ?? "OPEN" })),
    activity: acts,
    revealed: hist?.revealed ?? null,
  };
}

// ---------- batches ----------

async function toBatches(rows: Row[]): Promise<Batch[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => String(r.batch_id));
  const [flows, trades, lim] = await Promise.all([
    sql`select * from ${T("batch_flow")} where batch_id in ${sql(ids)}`,
    sql`select batch_id, slot, buy, amount_in, min_out from ${T("batch_trade")} where batch_id in ${sql(ids)} order by id`,
    limits(),
  ]);
  const len = BigInt(lim.batchSeconds);
  return rows.map((r) => {
    const f = flows.filter((x) => String(x.batch_id) === String(r.batch_id));
    const t = trades.filter((x) => String(x.batch_id) === String(r.batch_id));
    const settled = new Set(f.filter((x) => !x.failed).map((x) => Number(x.slot)));
    // Notional in USD (WAD), USDG counted at 1 USD: settled sells at their clearing price; trades not settled at
    // their own terms (buys: USDG in, sells: the minimum USDG out).
    let usdgRaw = 0n;
    for (const x of f) if (!x.failed) usdgRaw += BigInt(x.usdg_in) + (BigInt(x.asset_in) * BigInt(x.sell_clearing_wad)) / WAD;
    for (const x of t) if (!settled.has(Number(x.slot))) usdgRaw += x.buy ? BigInt(x.amount_in) : BigInt(x.min_out);
    const start = BigInt(r.batch_id) * len;
    return {
      batchId: String(r.batch_id), openedAt: iso(start)!, closedAt: r.closed_at ? iso(r.closed_at)! : iso(start + len)!,
      status: r.status === "open" ? "open" : f.some((x) => x.failed) ? "failed" : "settled", tradeCount: r.trade_count,
      notionalUsd: String(usdgRaw * 10n ** 12n),
      flows: f.map((x) => ({ ticker: tickerOf(Number(x.slot)), usdgIn: String(x.usdg_in), assetIn: String(x.asset_in), buyClearingWad: String(x.buy_clearing_wad), sellClearingWad: String(x.sell_clearing_wad) })),
      tx: r.tx ?? null,
      trades: t.map((x) => ({ assetIn: x.buy ? "USDG" : tickerOf(Number(x.slot)), assetOut: x.buy ? tickerOf(Number(x.slot)) : "USDG", amountIn: String(x.amount_in), minOut: String(x.min_out) })),
    };
  });
}

// ---------- the source ----------

export function createLiveSource(): DataSource {
  return {
    system: () => cached("system", 5_000, async (): Promise<System> => {
      const [s, emergency, p0, p1, p2, epochId, block, lim, open, lanternRows] = await Promise.all([
        session(),
        read<boolean>(addrs.MarketCalendar, marketCalendarAbi, "emergencyClosed"),
        read<boolean>(addrs.AtreidConfig, atreidConfigAbi, "pausedNewLeases"),
        read<boolean>(addrs.AtreidConfig, atreidConfigAbi, "pausedNewBorrows"),
        read<boolean>(addrs.AtreidConfig, atreidConfigAbi, "pausedDeposits"),
        read<bigint>(addrs.PriceEpochs, priceEpochsAbi, "current"),
        client.getBlockNumber(),
        limits(),
        sql`select count(*)::int as n from ${T("lantern_request")} where revealed_at is null`,
        // Lantern members that report to service_status (name "lantern..."); online means a report in the last 15 minutes.
        maybe(sql`select ok, last_run_at from ${O("service_status")} where name like 'lantern%'`),
      ]);
      const ep = await read<{ openedAt: bigint }>(addrs.PriceEpochs, priceEpochsAbi, "epoch", [epochId]);
      const fresh = (lanternRows as Row[]).filter((r) => r.ok && r.last_run_at && Date.now() - new Date(r.last_run_at).getTime() < 900_000).length;
      return {
        chainId, dataMode: "live", now: new Date().toISOString(),
        session: { state: STATES[s.state], windowClose: s.windowClose ? iso(s.windowClose) : null, nextOpen: s.nextOpen ? iso(s.nextOpen) : null, closedSince: s.closedSince ? iso(s.closedSince) : null, calendarStale: s.calendarStale, emergencyClosed: emergency },
        pauses: { newLeases: p0, newBorrows: p1, deposits: p2 },
        priceEpoch: { id: Number(epochId), openedAt: iso(ep.openedAt)! },
        lantern: { ...lim.lantern, online: fresh, openRequests: open[0].n, reported: lanternRows.length > 0 },
        // The block the indexer has read (Ponder /status); the chain head only when that can't be read.
        contracts: addrs, lastIndexedBlock: String((await indexerBlock())?.number ?? block),
        limits: { batchSeconds: lim.batchSeconds, maxBatchNotionalUsd: lim.maxBatchNotionalUsd, creditLineByTier: lim.creditLineByTier, maxReachableTier: lim.maxReachableTier },
      };
    }),
    prices: () => cached("prices", 5_000, async (): Promise<Price[]> => {
      const [assets, s] = await Promise.all([assetList(), session()]);
      return Promise.all(assets.map(async (a, i) => {
        const [[p, stale, at], feed] = await Promise.all([
          read<[bigint, boolean, bigint]>(addrs.OracleRouter, oracleRouterAbi, "getPrice", [a.address]),
          read<readonly [Address, number, string, number, number, number, boolean]>(addrs.OracleRouter, oracleRouterAbi, "feeds", [a.address]),
        ]);
        // OracleRouter uses heartbeatClosed while CLOSED and heartbeatOpen otherwise; USDG without a feed is fixed at 1.
        const hb = !feed[6] ? 0 : s.state === 2 ? feed[5] : feed[4];
        return { ticker: tickerOf(i), slot: i, address: a.address, priceWad: String(p), stale, updatedAt: iso(at)!, heartbeatSeconds: Number(hb) };
      }));
    }),
    assets: assetList,
    vault: () => cached("vault", 5_000, async (): Promise<Vault> => {
      const v = addrs.AnchorVault;
      const [ta, td, idle, res, util, cap, plc, fund, shielded, supply, base, rate, rf, lim, ...perTier] = await Promise.all([
        read<bigint>(v, anchorVaultAbi, "totalAssets"), read<bigint>(v, anchorVaultAbi, "totalDebt"), read<bigint>(v, anchorVaultAbi, "idle"),
        read<bigint>(v, anchorVaultAbi, "reservesAccrued"), read<bigint>(v, anchorVaultAbi, "utilizationWad"), read<bigint>(v, anchorVaultAbi, "depositCap"),
        read<bigint>(v, anchorVaultAbi, "perLenderCap"), read<bigint>(v, anchorVaultAbi, "balanceOf", [addrs.InsuranceFund]),
        read<bigint>(v, anchorVaultAbi, "balanceOf", [addrs.ShieldedPool]), read<bigint>(v, anchorVaultAbi, "totalSupply"),
        read<bigint>(v, anchorVaultAbi, "baseRateWad"), read<readonly [bigint, bigint, bigint, bigint]>(v, anchorVaultAbi, "rate"),
        read<number>(v, anchorVaultAbi, "reserveFactorBps"), limits(),
        ...[0, 1, 2, 3].flatMap((t) => [read<bigint>(v, anchorVaultAbi, "tierScaledTotal", [BigInt(t)]), read<bigint>(v, anchorVaultAbi, "currentIndex", [t])]),
      ]);
      const prem = lim.premiumBps.map(BigInt);
      const rates = prem.map((p) => base + p * 10n ** 14n);
      // Lender rate: interest every tier pays now, less the reserve share, spread over all vault assets.
      let interest = 0n;
      for (let t = 0; t < 4; t++) interest += ((perTier[2 * t] * perTier[2 * t + 1]) / RAY) * rates[t];
      const lender = ta === 0n ? 0n : (interest * (10_000n - BigInt(rf))) / 10_000n / ta;
      return {
        totalAssets: String(ta), totalDebt: String(td), idle: String(idle), reserves: String(res), insuranceFund: String(fund),
        utilizationWad: String(util), borrowRateWadByTier: rates.map(String),
        lenderRateWad: String(lender), depositCap: String(cap), perLenderCap: String(plc),
        // USDG has 6 decimals and aUSDG 12 (decimals offset 6): USDG per whole aUSDG, WAD = ta * 1e6 * 1e18 / supply.
        sharePriceWad: String(supply === 0n ? WAD : (ta * 10n ** 24n) / supply), shieldedShareBps: supply === 0n ? 0 : Number((shielded * 10_000n) / supply),
        // rate() returns (base, slope1, slope2, kink).
        rateModel: { baseWad: String(rate[0]), slope1Wad: String(rate[1]), slope2Wad: String(rate[2]), kinkWad: String(rate[3]), reserveFactorBps: Number(rf), premiumBps: lim.premiumBps },
      };
    }),
    async vaultHistory(range) {
      const days = { "7d": 7, "30d": 30, "90d": 90 }[range];
      const rows = await sql`select * from ${O("vault_snapshot")} where ts > now() - ${`${days} days`}::interval order by ts`;
      return rows.map((r) => ({ ts: new Date(r.ts).toISOString(), totalAssets: String(r.total_assets), totalDebt: String(r.total_debt), utilizationWad: String(r.utilization_wad), sharePriceWad: String(r.share_price_wad) }));
    },
    line,
    lease,
    async batches(cursor) {
      const rows = cursor && /^\d+$/.test(cursor)
        ? await sql`select * from ${T("batch")} where batch_id < ${cursor} order by batch_id desc limit 50`
        : await sql`select * from ${T("batch")} order by batch_id desc limit 50`;
      return toBatches(rows);
    },
    async batch(id) {
      if (!/^\d+$/.test(id)) return null;
      return (await toBatches(await sql`select * from ${T("batch")} where batch_id = ${id}`))[0] ?? null;
    },
    async epochs() {
      const rows = await sql`select * from ${T("price_epoch")} order by epoch desc limit 51`;
      // Reason: a session change, or the asset with the largest move from the epoch before.
      return rows.slice(0, 50).map((r, i) => {
        const prev = rows[i + 1];
        const prices = (r.prices as string[]).map(BigInt);
        let reason: "move" | "session" = "session";
        let triggerAsset: string | null = null;
        if (prev && prev.session_state === r.session_state) {
          reason = "move";
          const pp = (prev.prices as string[]).map(BigInt);
          let best = -1n;
          prices.forEach((x, s) => {
            const y = pp[s] ?? 0n;
            const move = y === 0n || x === 0n ? (x === y ? 0n : 10_000n) : ((x > y ? x - y : y - x) * 10_000n) / y;
            if (move > best) [best, triggerAsset] = [move, tickerOf(s)];
          });
        }
        return { epoch: Number(r.epoch), openedAt: iso(r.opened_at)!, reason, triggerAsset, prices: prices.map(String) };
      });
    },
    reelIns: () => cached("reelIns", 5_000, async (): Promise<ReelIn[]> => {
      const [rows, tickerOfAddr] = await Promise.all([
        sql`select r.*, m.name as meta_name, w.amount as written_off from ${T("reel_in")} r
            left join ${O("lease_metadata")} m on m.lease_id = r.lease_id
            left join ${T("loan_event")} w on w.tx = r.tx and w.lease_id = r.lease_id and w.kind = 'writeoff'
            order by r.ts desc limit 100`,
        tickerByAddress(),
      ]);
      // Repaid counts the Lease's own USDG (repaid first, no bonus) and the reeler's USDG. Bad debt is what the
      // same transaction wrote off once the Lease was empty.
      return rows.map((r) => ({
        leaseId: String(r.lease_id), name: r.meta_name ?? `Lease ${r.lease_id}`, reeler: r.reeler, ticker: BigInt(r.seized) === 0n ? "USDG" : tickerOfAddr(r.asset),
        repaid: String(BigInt(r.usdg_first) + BigInt(r.repaid)), seized: String(r.seized), ts: iso(r.ts)!, tx: r.tx, badDebt: String(r.written_off ?? "0"),
      }));
    }),
    async candidates() {
      const [all, req, lim] = await Promise.all([summaries(), sql`select * from ${T("lantern_request")}`, limits()]);
      const now = Date.now();
      return {
        watch: all.filter((l) => l.deadline && !l.graveyardReason && Date.parse(l.deadline) - now < 3_600_000).map((l) => ({ leaseId: l.leaseId, name: l.name, minutesLeft: Math.max(0, Math.round((Date.parse(l.deadline!) - now) / 60_000)), band: l.band })),
        lapsed: req.map((r) => ({ leaseId: String(r.lease_id), name: all.find((l) => l.leaseId === String(r.lease_id))?.name ?? `Lease ${r.lease_id}`, sharesReceived: r.shares_received, threshold: lim.lantern.threshold, revealed: r.revealed_at !== null })),
      };
    },
    async graveyard() {
      return (await summaries()).filter((l) => l.graveyardReason).map(strip);
    },
    async health(): Promise<Health> {
      const head = await client.getBlockNumber();
      const rows = await sql`select * from ${O("service_status")}`.catch(() => []);
      // Lag is the chain head minus the block the indexer has reached (Ponder /status). Blocks since the
      // last note would grow on a quiet chain and raise a false alarm.
      const indexed = await indexerBlock();
      const lag = indexed === undefined ? Number.MAX_SAFE_INTEGER : Math.max(0, Number(head - indexed.number));
      // Robinhood Chain makes several blocks a second, so health is judged by time: the indexed block is
      // at most 5 minutes old.
      const fresh = indexed !== undefined && Date.now() / 1000 - indexed.timestamp < 300;
      const services = (rows as { name: string; ok: boolean; detail: string; last_run_at: Date | null }[]).map((r) => ({ name: r.name, ok: r.ok, detail: r.detail, lastRunAt: r.last_run_at ? r.last_run_at.toISOString() : null }));
      return { ok: services.every((s) => s.ok) && fresh, indexerLagBlocks: lag, services };
    },
  };
}

// ---------- wallet scanning (paged, at most 5,000 leaves per request) ----------

export const PAGE_MAX = 5_000;

export async function tree(from: number, limit = PAGE_MAX) {
  const [rows, last] = await Promise.all([
    sql`select leaf_index, commitment, root from ${T("note_commitment")} where leaf_index >= ${from} order by leaf_index limit ${limit}`,
    sql`select leaf_index, root from ${T("note_commitment")} order by leaf_index desc limit 100`,
  ]);
  return {
    root: String(last[0]?.root ?? "0"), recentRoots: last.map((r) => String(r.root)).reverse(),
    leafCount: last[0] ? Number(last[0].leaf_index) + 1 : 0, leaves: rows.map((r) => String(r.commitment)),
  };
}

export async function ciphertexts(from: number, limit = PAGE_MAX) {
  const rows = await sql`select leaf_index, commitment, ciphertext, block from ${T("note_commitment")} where leaf_index >= ${from} order by leaf_index limit ${limit}`;
  return rows.map((r) => {
    let ciphertext = null;
    try {
      const [eph, data, tag] = decodeAbiParameters([{ type: "uint256[2]" }, { type: "uint256[]" }, { type: "uint256" }], r.ciphertext);
      ciphertext = { ephemeral: { x: String(eph[0]), y: String(eph[1]) }, data: data.map(String), tag: String(tag) };
    } catch {
      // Not every leaf carries a decodable ciphertext (for example a shielded deposit with an empty one).
    }
    return { leafIndex: Number(r.leaf_index), commitment: String(r.commitment), ciphertext, blockNumber: String(r.block) };
  });
}

/** Leaf of a revealed Lease's latest unspent note, so a reeler's browser does not have to scan every note. */
export async function revealedNote(id: bigint): Promise<{ leafIndex: number } | null> {
  const h = await revealedHistory(id);
  return h && h.latestLeaf !== null ? { leafIndex: h.latestLeaf } : null;
}

/** Shielded deposits (amount and shares are public at deposit), paged by leaf index, and the association sets: the 10
 *  newest built plus every set the guardian published onchain, so a published set never drops out of the list. */
export async function association(after = -1) {
  const PAGE = 5_000;
  // Indexer progress first, then the rows: the rows then hold at least every deposit up to indexedBlock.
  const indexed = await indexerBlock();
  const deps = await sql`select n.leaf_index, n.commitment, f.shares, f.block from ${T("vault_flow")} f join ${T("note_commitment")} n on n.tx = f.tx
                         where f.kind = 'shield' and n.leaf_index > ${after} order by n.leaf_index limit ${PAGE}`;
  const sets = await sql`select s.root, s.leaves, s.built_at, r.active_at from ${O("association_set")} s
                         left join ${T("association_root")} r on r.root = s.root
                         where s.root in (select root from ${O("association_set")} order by built_at desc limit 10) or r.root is not null
                         order by s.built_at desc limit 200`
    // An indexer build without the association_root table: the 10 newest sets, as before.
    .catch(() => sql`select root, leaves, built_at, null as active_at from ${O("association_set")} order by built_at desc limit 10`)
    .catch(() => []);
  return {
    deposits: deps.map((r) => ({ commitment: String(r.commitment), shares: String(r.shares), block: String(r.block), leafIndex: Number(r.leaf_index) })),
    sets: await Promise.all(sets.map(async (r) => {
      // The indexed proposal is enough; sets not seen as proposed yet are checked onchain, which covers indexer lag.
      const at = r.active_at != null ? BigInt(r.active_at) : await read<bigint>(addrs.ShieldedPool, shieldedPoolAbi, "associationRoots", [BigInt(r.root)]).catch(() => 0n);
      return { root: String(r.root), leaves: (r.leaves as string[]).map(String), builtAt: (r.built_at as Date).toISOString(), activeAt: at === 0n ? null : iso(at) };
    })),
    next: deps.length === PAGE ? Number(deps[deps.length - 1].leaf_index) : null,
    indexedBlock: indexed ? String(indexed.number) : undefined,
  };
}

/** Message a Lantern member signs with its gas key once a minute (apps/lantern/src/node.ts). */
export const lanternHeartbeatMessage = (index: number, ts: number) => `Atreid Lantern heartbeat ${index} ${ts}`;

/** Records a Lantern member heartbeat when the signer is that member's registered gas account and the time is within
 *  two minutes. /api/system counts members with a heartbeat in the last 15 minutes as online. */
export async function lanternHeartbeat(index: number, ts: number, signature: `0x${string}`): Promise<boolean> {
  if (Math.abs(Date.now() / 1000 - ts) > 120) return false;
  const member = await cached(`lantern-member:${index}`, 600_000, () =>
    read<readonly [Address, bigint, bigint]>(addrs.LanternRegistry, lanternRegistryAbi, "members", [BigInt(index)]));
  if (/^0x0{40}$/i.test(member[0])) return false;
  const ok = await client.verifyMessage({ address: member[0], message: lanternHeartbeatMessage(index, ts), signature }).catch(() => false);
  if (!ok) return false;
  await sql`insert into ${O("service_status")} (name, ok, detail, last_run_at) values (${`lantern-${index + 1}`}, true, 'heartbeat', now())
            on conflict (name) do update set ok = true, detail = 'heartbeat', last_run_at = now()`;
  return true;
}

export async function getMetadata(hash: string) {
  const r = await sql`select json from ${O("blob")} where hash = ${hash}`;
  return r[0] ? JSON.parse(r[0].json) : null;
}

export async function putMetadata(hash: string, json: string) {
  await sql`insert into ${O("blob")} (hash, json) values (${hash}, ${json}) on conflict do nothing`;
}

/** The logo data URL of a Lease's linked metadata, or null. */
export async function logoOf(leaseId: bigint): Promise<string | null> {
  const r = await sql`select b.json from ${O("lease_metadata")} m join ${O("blob")} b on b.hash = m.hash where m.lease_id = ${leaseId.toString()}`;
  if (!r[0]) return null;
  const logo = (JSON.parse(r[0].json) as { logo?: unknown }).logo;
  return typeof logo === "string" ? logo : null;
}

/** Links metadata to a Lease when the Lease owner signed "Atreid metadata <hash> for Lease <id>". */
export async function linkMetadata(leaseId: bigint, hash: `0x${string}`, signature: `0x${string}`, meta: { name: string; tagline: string; url: string | null }) {
  const owner = await read<Address>(addrs.LeaseRegistry, leaseRegistryAbi, "ownerOf", [leaseId]);
  const ok = await client.verifyMessage({ address: owner, message: `Atreid metadata ${hash} for Lease ${leaseId}`, signature });
  if (!ok) return false;
  await sql`insert into ${O("lease_metadata")} (lease_id, hash, name, tagline, url, verified_hash)
            values (${leaseId.toString()}, ${hash}, ${meta.name}, ${meta.tagline}, ${meta.url}, true)
            on conflict (lease_id) do update set hash = excluded.hash, name = excluded.name, tagline = excluded.tagline, url = excluded.url, verified_hash = true`;
  return true;
}
