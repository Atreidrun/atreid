// Turns a reference agent's Logbook into a replay case (docs/20 section 3.2). Without PUBLISH=1 it only reads: it opens
// the book in memory with the agent's own view key and says whether it makes a case. With PUBLISH=1 the Lease owner
// signs PublishCase and opens the book onchain. That can't be undone, and the Lease can't log again afterwards.
// Env: AGENT_RPC_URL, AGENT_CHAIN_ID, AGENT_CONTRACTS_JSON, ADDONS_JSON, AGENT_LEASE_ID, AGENT_VIEW_KEY, AGENT_NAME,
//      LOG_FROM_BLOCK, OWNER_PK (only with PUBLISH=1). No key is logged.
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  PUBLISH_CASE_TYPES, buildCase, caseHash, decryptLogEntry, deriveLogKey, leaseRegistryAbi, logbookAbi, priceEpochsAbi, publishCaseDomain, riskEngineAbi,
  type CaseAsset, type ChainEpoch, type LogPlain,
} from "@atreid/shared";
import { agentLayer } from "@atreid/sdk";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const chainId = Number(env("AGENT_CHAIN_ID"));
if (chainId !== 46630) throw new Error("publish-case runs on testnet (46630) only");
const raw = JSON.parse(env("AGENT_CONTRACTS_JSON")) as Record<string, Address>;
const core = (long: string, short: string): Address => {
  const a = raw[long] ?? raw[short];
  if (!a) throw new Error(`AGENT_CONTRACTS_JSON has no ${long}`);
  return a;
};
const logbook = (JSON.parse(env("ADDONS_JSON")) as Record<string, Address>).Logbook;
if (!logbook) throw new Error("ADDONS_JSON has no Logbook");
const leaseId = BigInt(env("AGENT_LEASE_ID"));
const key = deriveLogKey(leaseId, BigInt(env("AGENT_VIEW_KEY")));
const transport = http(env("AGENT_RPC_URL"));
const pub = createPublicClient({ transport });
const read = <T>(address: Address, abi: readonly unknown[], functionName: string, args: unknown[] = []) =>
  pub.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never }) as Promise<T>;

type Book = { keyCommit: Hex; head: Hex; count: bigint; openedAt: bigint };
const book = await read<Book>(logbook, logbookAbi, "book", [leaseId]);
if (agentLayer.keyCommitOf(key) !== book.keyCommit) throw new Error("the view key does not match the book");

const event = (logbookAbi as readonly { type: string; name?: string }[]).find((x) => x.type === "event" && x.name === "Entry");
type Log = { args: { index: bigint; at: bigint; entry: Hex } };
const head = await pub.getBlockNumber();
const logs: { index: bigint; at: bigint; entry: Hex }[] = [];
for (let from = BigInt(env("LOG_FROM_BLOCK")); from <= head; from += 50_000n) {
  const to = from + 49_999n < head ? from + 49_999n : head;
  const found = (await pub.getLogs({ address: logbook, event: event as never, args: { leaseId } as never, fromBlock: from, toBlock: to })) as unknown as Log[];
  logs.push(...found.map((l) => ({ index: BigInt(l.args.index), at: BigInt(l.args.at), entry: l.args.entry })));
}
logs.sort((a, b) => Number(a.index - b.index));
const entries = await Promise.all(logs.map(async (l) => ({
  index: l.index, entry: l.entry,
  plain: await decryptLogEntry(key, leaseId, l.entry).catch((): LogPlain => ({ v: 1, t: Number(l.at), kind: "note", reason: "" })),
})));

const E = core("PriceEpochs", "epochs"), R = core("RiskEngine", "risk");
const count = await read<bigint>(E, priceEpochsAbi, "count");
const epochs: ChainEpoch[] = [];
for (let id = count > 400n ? count - 400n : 0n; id < count; id++) {
  const e = await read<{ openedAt: bigint; sessionState: number; closedAfterGrace: boolean; prices: readonly bigint[] }>(E, priceEpochsAbi, "epoch", [id]);
  epochs.push({ id, openedAt: e.openedAt, sessionState: Number(e.sessionState), closedAfterGrace: e.closedAfterGrace, prices: e.prices });
}
const n = Number(await read<bigint>(R, riskEngineAbi, "assetCount"));
const assets: CaseAsset[] = [];
for (let i = 0; i < n; i++) {
  const asset = await read<Address>(R, riskEngineAbi, "assets", [BigInt(i)]);
  const [, slot, decimals, ltvOpenBps, ltvClosedBps, ltOpenBps, ltClosedBps] = await read<readonly [boolean, number, number, number, number, number, number]>(R, riskEngineAbi, "params", [asset]);
  assets.push({ slot, ticker: `slot ${slot}`, decimals, ltvOpenBps, ltvClosedBps, ltOpenBps, ltClosedBps });
}
const r = entries.length
  ? buildCase({
    source: "owner", leaseId, agentName: env("AGENT_NAME"), entries, head: book.head, epochs, assets, epochMoveBps: Number(await read<number>(E, priceEpochsAbi, "epochMoveBps")),
    endAt: logs[logs.length - 1]!.at, ending: "The owner opened this book and agreed to publish it as a replay.",
  })
  : { ok: false as const, why: "the book is empty" };
// The web app names the assets, so its case hash differs from one built here; only readiness counts.
console.log(JSON.stringify({ lease: leaseId.toString(), entries: entries.length, epochs: epochs.length, ready: r.ok, ...(r.ok ? { decisions: r.case.decisions.length, localHash: caseHash(r.case) } : { why: r.why }) }));

if (process.env.PUBLISH === "1") {
  if (!r.ok) throw new Error("the book does not make a case, so it stays sealed");
  const account = privateKeyToAccount(env("OWNER_PK") as Hex);
  const owner = await read<Address>(core("LeaseRegistry", "leases"), leaseRegistryAbi, "ownerOf", [leaseId]);
  if (owner.toLowerCase() !== account.address.toLowerCase()) throw new Error("OWNER_PK is not the Lease owner");
  const signature = await account.signTypedData({
    domain: publishCaseDomain(chainId, logbook), types: PUBLISH_CASE_TYPES, primaryType: "PublishCase", message: { leaseId, head: book.head, count: book.count },
  });
  if (book.openedAt === 0n) {
    const { request } = await pub.simulateContract({ address: logbook, abi: logbookAbi as never, functionName: "openByOwner" as never, args: [leaseId, key] as never, account });
    const hash = await createWalletClient({ account, transport }).writeContract({ ...(request as object), chain: null } as never);
    if ((await pub.waitForTransactionReceipt({ hash })).status !== "success") throw new Error(`openByOwner failed: ${hash}`);
    console.log(JSON.stringify({ opened: hash }));
  }
  console.log(`REPLAY_CASES_JSON ${JSON.stringify([{ leaseId: leaseId.toString(), head: book.head, count: Number(book.count), signature }])}`);
}
