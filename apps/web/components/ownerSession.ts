"use client";
// Owner and auditor access to a Lease's private side, all in the browser (docs/18 section 11). Loaded on the first
// click, so pages stay light. Keys, notes and the decrypted view stay in this tab's memory and are dropped when the
// wallet changes account or network (components/wallet.ts).
import { createPublicClient, http, type Address } from "viem";
import { leaseRegistryAbi, creditRegistryAbi, assetValue, debtUsd, actionsCopy } from "@atreid/shared";
import {
  createAtreid, scoreOf, readSnapshot, readDebt, liquidationRisk, healthBand, decodeAccount, fetchNoteRows, atreidChain, newOperatorKey,
  AtreidRuleError, TIER_RULES, type VeilAccount, type Addresses,
} from "@atreid/sdk";
import { deriveLeaseKeys, leaseKeyHash, scan, accountCommitment, type Ciphertext, type ScoreStats } from "@atreid/veil";
import { connect, veilKeys, type Session } from "./lender";
import type { LiveCfg } from "./lenderView";
import { workerProver } from "./workerProver";
import { cached, remember } from "./wallet";
import type { OwnerView } from "./PrivatePanel";

export { approveExact } from "./lender";
export { newOperatorKey, AtreidRuleError };

export type OwnerSession = { s: Session; veil: VeilAccount; slot: number; leaseSecret: bigint; viewKey: bigint; addresses: Addresses };

export const addressesOf = (c: Record<string, Address>): Addresses => ({
  pool: c.ShieldedPool, risk: c.RiskEngine, epochs: c.PriceEpochs, vault: c.AnchorVault, credit: c.CreditRegistry, leases: c.LeaseRegistry, settler: c.BatchSettler,
});

/**
 * Connects, checks the wallet owns the Lease, signs once for the Veil key, finds the Lease slot whose key hash matches
 * and scans the notes. Reuses an unlocked Lease from this tab while the wallet stays the same.
 */
export async function unlockLease(cfg: LiveCfg, leaseId: string, step: (t: string) => void): Promise<OwnerSession> {
  const s = await connect(cfg);
  const hit = cached<OwnerSession>(`lease:${leaseId}`);
  if (hit) return hit;
  const addresses = addressesOf(cfg.contracts);
  const owner = (await s.pc.readContract({ address: addresses.leases, abi: leaseRegistryAbi, functionName: "ownerOf", args: [BigInt(leaseId)] })) as Address;
  if (owner.toLowerCase() !== s.account.toLowerCase()) throw new AtreidRuleError("NotOwner", actionsCopy.errors.notOwner);
  step(actionsCopy.owner.signing);
  const keys = await veilKeys(s);
  step(actionsCopy.owner.finding);
  const lease = (await s.pc.readContract({ address: addresses.leases, abi: leaseRegistryAbi, functionName: "lease", args: [BigInt(leaseId)] })) as { leaseKeyHash: bigint };
  const slot = Array.from({ length: 256 }, (_, i) => i).find((i) => leaseKeyHash(deriveLeaseKeys(keys, i).leaseSecret) === lease.leaseKeyHash);
  if (slot === undefined) throw new AtreidRuleError("NotOwner", actionsCopy.errors.notOwner);
  const lk = deriveLeaseKeys(keys, slot);
  step(actionsCopy.owner.scanning);
  const atreid = createAtreid({ chainId: cfg.chainId, rpcUrl: cfg.rpcUrl, apiUrl: window.location.origin, addresses, prove: workerProver() });
  const veil = await atreid.veil.fromKeys({ leaseId: BigInt(leaseId), signerSecret: keys.spendingKey, role: 0, leaseSecret: lk.leaseSecret, viewKey: lk.viewKey });
  return remember(s.epoch, `lease:${leaseId}`, { s, veil, slot, leaseSecret: lk.leaseSecret, viewKey: lk.viewKey, addresses });
}

const WAD = 10n ** 18n;
const bandOf = (tensionWad: bigint, band: number): OwnerView["band"] => (tensionWad >= WAD ? "snapped" : (["slack", "taut", "strained"] as const)[band] ?? "strained");
const iso = (unix: bigint) => (unix > 0n ? new Date(Number(unix) * 1000).toISOString() : null);

function toView(st: { balances: bigint[]; debt: bigint; creditLine: bigint; deadline: bigint; tensionWad: bigint; band: number; stats: ScoreStats; tide: string; equityUsd: bigint; pending: number }): OwnerView {
  const { score, components } = scoreOf(st.stats, Math.floor(Date.now() / 86_400_000));
  return {
    balances: st.balances.map(String), tensionWad: String(st.tensionWad), equityUsd: String(st.equityUsd), score, components,
    band: bandOf(st.tensionWad, st.band), debt: String(st.debt), creditLine: String(st.creditLine), deadline: iso(st.deadline),
    tide: st.tide === "high" ? "high" : "low", activeDays: st.stats.activeDays, healthProofs: st.stats.healthProofs, tradeCount: st.stats.tradeCount, pending: st.pending,
  };
}

/** The owner's private view from the decrypted note. */
export async function ownerViewOf(o: OwnerSession): Promise<OwnerView> {
  return toView(await o.veil.status());
}

/** Current tier, any proposal waiting for its delay, and the highest tier open in beta. */
export async function tierOf(o: OwnerSession) {
  const t = await o.veil.tierState();
  const max = Number(await o.s.pc.readContract({ address: o.addresses.credit, abi: creditRegistryAbi, functionName: "maxReachableTier" }));
  return { ...t, max, next: t.tier < 3 ? { tier: t.tier + 1, ...TIER_RULES[t.tier + 1] } : null };
}

/**
 * Auditor view: decrypts the public note list with a shared view key, in this browser only. The key is never sent:
 * the page downloads every note and tries the key locally. Without the Lease secret, spent notes can't be told
 * apart, so this shows the newest note the key opens.
 */
export async function auditLease(cfg: LiveCfg, leaseId: bigint, viewKey: bigint): Promise<OwnerView | null> {
  const rows = await fetchNoteRows("", { cache: "no-store" });
  const parsed = rows.filter((r) => r.ciphertext).map((r) => {
    const c = r.ciphertext!;
    const ct: Ciphertext = { ephemeral: { x: BigInt(c.ephemeral.x), y: BigInt(c.ephemeral.y) }, data: c.data.map(BigInt), tag: BigInt(c.tag) };
    return { leafIndex: r.leafIndex, commitment: BigInt(r.commitment), ciphertext: ct, blockNumber: BigInt(r.blockNumber) };
  });
  let best: { n: NonNullable<ReturnType<typeof decodeAccount>>; pending: boolean } | undefined;
  for (const f of scan(parsed, viewKey)) {
    const n = decodeAccount(f.plaintext);
    if (!n || n.leaseId !== leaseId) continue;
    if (!best || n.nonce > best.n.nonce) best = { n, pending: accountCommitment(n) !== f.commitment };
  }
  if (!best) return null;
  const addresses = addressesOf(cfg.contracts);
  const client = createPublicClient({ chain: atreidChain(cfg.chainId, cfg.rpcUrl), transport: http(cfg.rpcUrl) });
  const snap = await readSnapshot(client as never, addresses);
  const { debt, creditLine, deadline } = await readDebt(client as never, addresses, leaseId);
  const r = liquidationRisk(snap.params, snap.market, best.n.balances, debt);
  let value = 0n;
  best.n.balances.forEach((b, i) => {
    if (b !== 0n && snap.market.prices[i] !== 0n) value += assetValue(b, snap.market.prices[i], snap.params.decimals[i]);
  });
  const d = debtUsd(debt, snap.market.prices[0], snap.params.decimals[0]);
  return toView({
    balances: best.n.balances, debt, creditLine, deadline, tensionWad: r.tensionWad, band: healthBand(r.tensionWad), stats: best.n.stats,
    tide: snap.market.sessionOpen ? "high" : "low", equityUsd: value > d ? value - d : 0n, pending: best.pending ? 1 : 0,
  });
}

