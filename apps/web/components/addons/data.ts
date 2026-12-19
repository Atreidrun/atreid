// Data for the add-ons (Decks, Riggers; the rest are in dataMore.ts). Same shapes in dummy and live
// mode (R10). Live mode reads the add-on contracts directly; their addresses come from ADDONS_JSON
// ({"TrancheVault":"0x...","RiggerPool":"0x...",...}), from deployments/<chain>.addons.json. Without it the pages say the add-on is not here.
import "server-only";
import { createPublicClient, http, type Address } from "viem";
import { addonFixtures, anchorVaultAbi, trancheVaultAbi, riggerPoolAbi, type Decks, type Riggers, type RiggerBacking, type LeaseSummary } from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";

export const CHAIN_ID = Number(process.env.CHAIN_ID ?? 46630);

export type AddonName = "TrancheVault" | "RiggerPool" | "BondMarket" | "KnotDesk" | "YieldRouter" | "TideHedge" | "LanternStake" | "AgentEquity";
export const ADDON_NAMES: AddonName[] = ["TrancheVault", "RiggerPool", "BondMarket", "KnotDesk", "YieldRouter", "TideHedge", "LanternStake", "AgentEquity"];

export function addonAddresses(): Partial<Record<AddonName, Address>> {
  try {
    return JSON.parse(process.env.ADDONS_JSON ?? "{}");
  } catch {
    return {};
  }
}

let client: ReturnType<typeof createPublicClient> | undefined;
export const rpc = () => (client ??= createPublicClient({ transport: http(process.env.RPC_URL) }));

const ZERO_SIDE = { value: "0", shares: "0", priceWad: "1000000000000000000" };
const S = (v: unknown) => (v as bigint).toString();

function joinLine(rows: RiggerBacking[], line: LeaseSummary[]): RiggerBacking[] {
  const byId = new Map(line.map((l) => [l.leaseId, l]));
  return rows.map((r) => {
    const l = byId.get(r.leaseId);
    return l ? { ...r, name: l.name, tier: l.tier, band: l.band, status: l.status, debt: l.debt } : r;
  });
}

export async function tranches(): Promise<Decks> {
  if (DATA_MODE === "dummy") return addonFixtures.tranches;
  const d = await data();
  const vault = await d.vault();
  const addr = addonAddresses().TrancheVault;
  const base: Decks = {
    ...addonFixtures.tranches, available: false, chainId: CHAIN_ID, address: null, seniorRateWad: "0", minJuniorBps: 0,
    seniorCap: "0", juniorCap: "0", senior: ZERO_SIDE, junior: ZERO_SIDE, juniorRatioBps: 0, vaultLenderRateWad: vault.lenderRateWad, lastSync: null,
  };
  if (!addr) return base;
  const c = { address: addr, abi: trancheVaultAbi } as const;
  const r = (functionName: string, args: unknown[] = []) => rpc().readContract({ ...c, functionName: functionName as never, args: args as never });
  const [rate, floor, sCap, jCap, sVal, jVal, sSh, jSh, sPx, jPx, ratio, last] = await Promise.all([
    r("seniorRateWad"), r("minJuniorBps"), r("seniorCap"), r("juniorCap"),
    r("classValue", [true]), r("classValue", [false]), r("totalShares", [true]), r("totalShares", [false]),
    r("sharePriceWad", [true]), r("sharePriceWad", [false]), r("juniorRatioBps"), r("lastSync"),
  ]);
  return {
    ...base,
    available: true,
    address: addr,
    seniorRateWad: S(rate),
    minJuniorBps: Number(floor),
    seniorCap: S(sCap),
    juniorCap: S(jCap),
    senior: { value: S(sVal), shares: S(sSh), priceWad: S(sPx) },
    junior: { value: S(jVal), shares: S(jSh), priceWad: S(jPx) },
    juniorRatioBps: Number(ratio),
    lastSync: Number(last) ? new Date(Number(last) * 1000).toISOString() : null,
  };
}

const LOSS_STATES = ["none", "lapsed", "resolved", "reported", "settled"] as const;

export async function riggers(): Promise<Riggers> {
  const d = await data();
  const line = await d.line({ graveyard: true });
  if (DATA_MODE === "dummy") {
    const leases = joinLine(addonFixtures.riggers.leases, line);
    return { ...addonFixtures.riggers, leases };
  }
  const addr = addonAddresses().RiggerPool;
  const base: Riggers = {
    ...addonFixtures.riggers, available: false, chainId: CHAIN_ID, address: null, maxBackingPerLease: "0", totalBacking: "0", leases: [],
  };
  if (!addr) return base;
  const c = { address: addr, abi: riggerPoolAbi } as const;
  const r = (functionName: string, args: unknown[] = []) => rpc().readContract({ ...c, functionName: functionName as never, args: args as never });
  const [maxBacking, cooldown, dispute, window] = await Promise.all([r("maxBackingPerLease"), r("EXIT_COOLDOWN"), r("DISPUTE_WINDOW"), r("REPORT_WINDOW")]);
  const rows: RiggerBacking[] = [];
  for (const l of line) {
    const id = BigInt(l.leaseId);
    const [backing, count, loss] = await Promise.all([r("backingOf", [id]), r("riggerCount", [id]), r("lossState", [id])]);
    if ((backing as bigint) === 0n && Number(count) === 0) continue;
    const ls = loss as { lapsedAt: bigint; maxDebt: bigint; resolvedAt: bigint; writtenOff: bigint; coveredByFund: bigint; disputeEndsAt: bigint; settled: boolean };
    const state = ls.settled ? 4 : ls.disputeEndsAt > 0n ? 3 : ls.resolvedAt > 0n ? 2 : ls.lapsedAt > 0n ? 1 : 0;
    rows.push({
      leaseId: l.leaseId, name: l.name, tier: l.tier, band: l.band, status: l.status, debt: l.debt,
      backing: S(backing), riggers: Number(count),
      loss: {
        state: LOSS_STATES[state], maxDebt: S(ls.maxDebt), writtenOff: S(ls.writtenOff), coveredByFund: S(ls.coveredByFund),
        disputeEndsAt: ls.disputeEndsAt > 0n ? new Date(Number(ls.disputeEndsAt) * 1000).toISOString() : null,
      },
    });
  }
  const totalBacking = rows.reduce((a, x) => a + BigInt(x.backing), 0n);
  return {
    ...base, available: true, address: addr, maxBackingPerLease: S(maxBacking), exitCooldownSeconds: Number(cooldown),
    disputeSeconds: Number(dispute), reportWindowSeconds: Number(window), totalBacking: totalBacking.toString(), leases: rows,
  };
}

/** USDG address for the client panels (the vault's asset). */
export async function usdgAddress(): Promise<Address | null> {
  if (DATA_MODE === "dummy") return null;
  const v = (JSON.parse(process.env.CONTRACTS_JSON ?? "{}") as Record<string, Address>).AnchorVault;
  if (!v) return null;
  return (await rpc().readContract({ address: v, abi: anchorVaultAbi, functionName: "asset" })) as Address;
}
