// Testnet add-on: the keeper is the RiggerPool reporter (decision 2026-12-11).
// For every Lease with rigger backing it records the debt at lapse (checkpoint), marks the debt cleared (markResolved),
// and reports a write off with the exact amounts from the AnchorVault WrittenOff event of that Lease. The guardian can
// veto a report for 2 days. checkpoint and markResolved are open to anyone; only reportLoss needs this key.
// Finally it settles reports whose veto window ended (also open to anyone). Funds only ever go to the vault or the fund.
import { ADDON_CHAINS } from "./addons.js";
import { decodeEventLog, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import type postgres from "postgres";

const poolAbi = parseAbi([
  "function totalUnits(uint256 leaseId) view returns (uint256)",
  "function lossState(uint256 leaseId) view returns ((uint64 lapsedAt, uint256 maxDebt, uint64 resolvedAt, uint256 writtenOff, uint256 coveredByFund, uint64 disputeEndsAt, bool settled, uint32 vetoCount))",
  "function checkpoint(uint256 leaseId)",
  "function markResolved(uint256 leaseId)",
  "function reportLoss(uint256 leaseId, uint256 writtenOff, uint256 coveredByFund)",
  "function settle(uint256 leaseId)",
]);
const registryAbi = parseAbi(["function nextLeaseId() view returns (uint256)", "function status(uint256 id) view returns (uint8)"]);
const vaultAbi = parseAbi([
  "function debtOf(uint256 leaseId) view returns (uint256)",
  "event WrittenOff(uint256 leaseId, uint256 debt, uint256 coveredByFund, uint256 lenderLoss)",
]);
const LAPSED = 3;

type Send = (address: Address, abi: unknown, functionName: string, args?: unknown[]) => Promise<Hex>;
type Ctx = { pub: PublicClient; send: Send; sql: postgres.Sql; A: Record<string, Address>; pool: Address; views: string; log: (o: object) => void };

/** The WrittenOff amounts for a Lease, read from the receipt of the write off the indexer recorded. */
async function writtenOff(c: Ctx, leaseId: bigint): Promise<{ debt: bigint; coveredByFund: bigint } | null> {
  const rows = await c.sql`select tx from ${c.sql(`${c.views}.loan_event`)} where lease_id = ${leaseId.toString()} and kind = 'writeoff' order by ts desc limit 1`;
  if (!rows.length) return null;
  const r = await c.pub.getTransactionReceipt({ hash: rows[0].tx as Hex });
  for (const l of r.logs) {
    if (l.address.toLowerCase() !== c.A.AnchorVault.toLowerCase()) continue;
    try {
      const e = decodeEventLog({ abi: vaultAbi, data: l.data, topics: l.topics });
      if (e.eventName === "WrittenOff" && e.args.leaseId === leaseId) return { debt: e.args.debt, coveredByFund: e.args.coveredByFund };
    } catch {}
  }
  return null;
}

export async function riggerJob(c: Ctx): Promise<string> {
  if (!ADDON_CHAINS.has(await c.pub.getChainId())) return "refused: unknown chain";
  const n = (await c.pub.readContract({ address: c.A.LeaseRegistry, abi: registryAbi, functionName: "nextLeaseId" })) as bigint;
  const done: string[] = [];
  let backed = 0;
  for (let id = 1n; id < n; id++) {
    if (((await c.pub.readContract({ address: c.pool, abi: poolAbi, functionName: "totalUnits", args: [id] })) as bigint) === 0n) continue;
    backed++;
    if (Number(await c.pub.readContract({ address: c.A.LeaseRegistry, abi: registryAbi, functionName: "status", args: [id] })) !== LAPSED) continue;
    const s = (await c.pub.readContract({ address: c.pool, abi: poolAbi, functionName: "lossState", args: [id] })) as {
      lapsedAt: bigint; maxDebt: bigint; resolvedAt: bigint; writtenOff: bigint; coveredByFund: bigint; disputeEndsAt: bigint; settled: boolean; vetoCount: number;
    };
    if (s.settled) continue;
    const debt = (await c.pub.readContract({ address: c.A.AnchorVault, abi: vaultAbi, functionName: "debtOf", args: [id] })) as bigint;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const run = async (fn: string, args: unknown[]) => {
      const tx = await c.send(c.pool, poolAbi, fn, args);
      await c.pub.waitForTransactionReceipt({ hash: tx });
      c.log({ job: "riggers", lease: id.toString(), fn, tx });
      done.push(`${fn} ${id}`);
    };
    // First sighting of the lapse (also with no debt, so riggers can exit once the report window passes), then again
    // whenever interest has grown the debt by more than 0.1%, so the report bound stays close to the real debt.
    if (s.lapsedAt === 0n || (debt > 0n && debt > s.maxDebt + s.maxDebt / 1000n)) { await run("checkpoint", [id]); continue; }
    if (debt === 0n && s.lapsedAt > 0n && s.resolvedAt === 0n) { await run("markResolved", [id]); continue; }
    if (s.resolvedAt > 0n && s.disputeEndsAt === 0n) {
      // After a guardian veto the keeper does not report again on its own: a person must look at the Lease first.
      if (s.vetoCount > 0) { c.log({ job: "riggers", lease: id.toString(), note: "vetoed, not reporting again" }); continue; }
      if (now > s.resolvedAt + 3n * 86_400n) continue; // report window closed, riggers can exit
      const w = await writtenOff(c, id);
      if (w && w.debt > 0n) {
        const loss = w.debt <= s.maxDebt ? w.debt : s.maxDebt;
        await run("reportLoss", [id, loss, w.coveredByFund <= loss ? w.coveredByFund : loss]);
      }
      continue;
    }
    if (s.disputeEndsAt > 0n && now > s.disputeEndsAt) await run("settle", [id]);
  }
  return done.length ? done.join(", ") : `${backed} backed Leases, nothing to do`;
}
