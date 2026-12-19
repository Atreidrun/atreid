// Lantern member node (docs/18 section 7.3). One process per member, each on its own host.
// Env: RPC_URL, LANTERN_REGISTRY, LEASE_REGISTRY, SHIELDED_POOL, LANTERN_INDEX (0..4), FROM_BLOCK (deploy block), API_URL
//      (optional: signed heartbeats to the web API),
//      LANTERN_SHARE_SECRET (this member's d_i, never logged), LANTERN_ACCOUNT_KEY (gas key).
import { createPublicClient, createWalletClient, http, parseAbiItem, type Hex, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { lanternRegistryAbi, leaseRegistryAbi } from "@atreid/shared";
import { encodeDleq, decodeDleq, mul, G } from "@atreid/veil";
import { shouldAnswer, makeShare, combine, type SubmittedShare } from "./logic.js";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const rpc = env("RPC_URL");
const lanternAddr = env("LANTERN_REGISTRY") as Address;
const leasesAddr = env("LEASE_REGISTRY") as Address;
const poolAddr = env("SHIELDED_POOL") as Address;
const index = Number(env("LANTERN_INDEX"));
const secret = BigInt(env("LANTERN_SHARE_SECRET"));
const account = privateKeyToAccount(env("LANTERN_ACCOUNT_KEY") as Hex);

const pub = createPublicClient({ transport: http(rpc) });
// The RPC limits getLogs to 10M blocks per request, so read from the deploy block in steps.
const fromBlock = BigInt(process.env.FROM_BLOCK ?? "0");
async function logsFrom<T>(get: (from: bigint, to: bigint) => Promise<T[]>): Promise<T[]> {
  const head = await pub.getBlockNumber();
  const out: T[] = [];
  for (let from = fromBlock; from <= head; from += 5_000_000n) {
    const to = from + 4_999_999n < head ? from + 4_999_999n : head;
    out.push(...(await get(from, to)));
  }
  return out;
}
const wallet = createWalletClient({ account, transport: http(rpc) });
const log = (o: object) => console.log(JSON.stringify({ t: new Date().toISOString(), member: index, ...o }));

const escapeEvent = parseAbiItem("event EscapeStored(uint256 indexed leaseId, uint256[5] escape)");
const shareEvent = parseAbiItem("event DecryptionShare(uint256 indexed leaseId, uint8 indexed member, uint256 shareX, uint256 shareY, bytes dleq)");

async function escapeOf(leaseId: bigint): Promise<readonly bigint[]> {
  const logs = await logsFrom((f, t) => pub.getLogs({ address: poolAddr, event: escapeEvent, args: { leaseId }, fromBlock: f, toBlock: t }));
  return logs[0]?.args.escape ?? [];
}

async function handle(leaseId: bigint) {
  const lease = (await pub.readContract({ address: leasesAddr, abi: leaseRegistryAbi, functionName: "lease", args: [leaseId] })) as { status: number; revealed: boolean };
  const escape = await escapeOf(leaseId);
  const check = shouldAnswer({ leaseId, status: Number(lease.status), escape });
  if (!check.ok) return log({ leaseId: String(leaseId), refused: check.reason });
  const done = await pub.readContract({ address: lanternAddr, abi: lanternRegistryAbi, functionName: "submitted", args: [leaseId, index] });
  if (!done) {
    const { share, dleq } = makeShare(secret, escape);
    const hash = await wallet.writeContract({ address: lanternAddr, abi: lanternRegistryAbi, functionName: "submitShare", args: [leaseId, index, share.x, share.y, encodeDleq(dleq)], chain: null });
    log({ leaseId: String(leaseId), shareTx: hash });
  }
  if (!lease.revealed) await tryReveal(leaseId, escape);
}

async function tryReveal(leaseId: bigint, escape: readonly bigint[]) {
  const logs = await logsFrom((f, t) => pub.getLogs({ address: lanternAddr, event: shareEvent, args: { leaseId }, fromBlock: f, toBlock: t }));
  const shares: SubmittedShare[] = [];
  for (const l of logs) {
    const m = Number(l.args.member);
    const [, sx, sy] = (await pub.readContract({ address: lanternAddr, abi: lanternRegistryAbi, functionName: "members", args: [BigInt(m)] })) as readonly [Address, bigint, bigint];
    shares.push({ index: BigInt(m + 1), share: { x: l.args.shareX!, y: l.args.shareY! }, sharePub: { x: sx, y: sy }, dleq: decodeDleq(l.args.dleq!) });
  }
  const keys = combine(escape, shares);
  if (!keys) return log({ leaseId: String(leaseId), waiting: `${shares.length} shares` });
  const hash = await wallet.writeContract({ address: leasesAddr, abi: leaseRegistryAbi, functionName: "revealEscape", args: [leaseId, keys.leaseSecret, keys.viewKey], chain: null });
  log({ leaseId: String(leaseId), revealTx: hash });
}

// This member's share and gas key must match what LanternRegistry.genesis registered for its index. A wrong install
// would only produce shares the combiner rejects, so stop loudly instead. Before genesis the slot is empty: wait.
async function shareMatchesChain(): Promise<"ok" | "before genesis" | "mismatch"> {
  const [acct, px, py] = (await pub.readContract({ address: lanternAddr, abi: lanternRegistryAbi, functionName: "members", args: [BigInt(index)] })) as readonly [Address, bigint, bigint];
  if (px === 0n && py === 0n) return "before genesis";
  const mine = mul(secret, G);
  return mine.x === px && mine.y === py && acct.toLowerCase() === account.address.toLowerCase() ? "ok" : "mismatch";
}
const first = await shareMatchesChain();
if (first === "mismatch") {
  log({ error: "share secret or gas key does not match LanternRegistry for this index; stopping" });
  process.exit(3);
}
log({ shareCheck: first });

const requestEvent = parseAbiItem("event DecryptRequested(uint256 indexed leaseId)");
pub.watchEvent({
  address: lanternAddr,
  event: requestEvent,
  onLogs: (logs) => logs.forEach((l) => handle(l.args.leaseId!).catch((e) => log({ error: String(e).slice(0, 200) }))),
});
setInterval(async () => {
  if ((await shareMatchesChain().catch(() => "ok")) === "mismatch") {
    log({ error: "share secret or gas key does not match LanternRegistry for this index; stopping" });
    process.exit(3);
  }
  // Signed heartbeat to the API (API_URL), so /status can show members online; the API checks the signer against
  // LanternRegistry. The share secret is never involved, only this member's gas key.
  if (process.env.API_URL) {
    const ts = Math.floor(Date.now() / 1000);
    const signature = await account.signMessage({ message: `Atreid Lantern heartbeat ${index} ${ts}` });
    await fetch(`${process.env.API_URL}/api/lantern/heartbeat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ index, ts, signature }), signal: AbortSignal.timeout(10_000) })
      .then((r) => { if (!r.ok) log({ heartbeatPost: r.status }); })
      .catch((e) => log({ heartbeatPost: String(e).slice(0, 80) }));
  }
  // Heartbeat and catch-up for requests missed while offline.
  const logs = await logsFrom((f, t) => pub.getLogs({ address: lanternAddr, event: requestEvent, fromBlock: f, toBlock: t }));
  for (const l of logs) await handle(l.args.leaseId!).catch(() => {});
  log({ heartbeat: true });
}, 60_000);
log({ started: true });
