// One time testnet examples for docs/21 with the reference agents. Safe to run again: every step checks the chain first.
//   1. A fleet of the reference agents, each a strain of the first generation.
//   2. A sealed manifest for each agent.
//   3. A treaty between two agent wallets with small bonds, paid from the owner's test USDG.
// Env: RPC_URL, CHAIN_ID, ADDONS_JSON, OWNER_KEY, SWARM_JSON (written by ops/scripts/swarm-prepare.mjs; private). Nothing
// secret is logged. EXPECT_FORK=1 refuses to run unless RPC_URL is a local anvil fork.
import { createPublicClient, createWalletClient, erc20Abi, http, zeroAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { agentLayer, atreidChain } from "@atreid/sdk";
import { handshakeSecretOf } from "./helm.js";
import { agentRegistryAbi, fleetAbi, handshakeRosterAbi, herdGuardAbi, treatyDeskAbi } from "@atreid/shared";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const log = (o: Record<string, unknown>) => console.log(JSON.stringify(o, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
type Swarm = {
  fleet: { seed: string; ceiling: string };
  agents: { name: string; walletKey: Hex; operatorKey: string; genome: Hex; manifest: string }[];
  treaty: { a: string; b: string; keyA: string; keyB: string; bond: string; period: number; periods: number };
};

const rpc = env("RPC_URL");
if (process.env.EXPECT_FORK === "1" && !/^http:\/\/127\.0\.0\.1:/.test(rpc)) throw new Error("not a local fork");
if (Number(env("CHAIN_ID")) !== 46630) throw new Error("the examples run on testnet 46630 only");
const chain = atreidChain(46630);
const transport = http(rpc);
const pub = createPublicClient({ chain, transport });
if ((await pub.getChainId()) !== 46630) throw new Error("RPC_URL is not chain 46630");
const A = JSON.parse(env("ADDONS_JSON")) as Record<string, Address>;
const S = JSON.parse(env("SWARM_JSON")) as Swarm;
const walletOf = (k: Hex) => createWalletClient({ chain, transport, account: privateKeyToAccount(k) });
const owner = walletOf(env("OWNER_KEY") as Hex);
const me = owner.account.address;
const agents = S.agents.map((a) => ({ ...a, wallet: walletOf(a.walletKey), address: privateKeyToAccount(a.walletKey).address }));
const read = <T>(address: Address, abi: unknown, functionName: string, args: unknown[] = []) =>
  pub.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never }) as Promise<T>;

async function send(fn: string, address: Address, abi: unknown, args: unknown[], from = owner) {
  const { request } = await pub.simulateContract({ address, abi: abi as never, functionName: fn as never, args: args as never, account: from.account });
  const hash = await from.writeContract(request as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${fn} failed: ${hash}`);
  log({ step: fn, tx: hash, gas: r.gasUsed });
}

const usdg = await read<Address>(A.TreatyDesk!, treatyDeskAbi, "usdg");
const bal = (a: Address) => read<bigint>(usdg, erc20Abi, "balanceOf", [a]);
const balances = async () => {
  for (const [name, a] of [["owner", me], ...agents.map((x) => [x.name, x.address] as const)] as [string, Address][]) log({ balance: name, address: a, wei: await pub.getBalance({ address: a }), usdg: await bal(a) });
};
await balances();

// Everything that could stop the run half way is checked first.
for (const a of agents) {
  const r = await read<{ owner: Address; leaseId: bigint; parent: Address }>(A.AgentRegistry!, agentRegistryAbi, "agent", [a.address]);
  const status = agentLayer.statusName(Number(await read(A.AgentRegistry!, agentRegistryAbi, "statusOf", [a.address])));
  if (r.owner.toLowerCase() !== me.toLowerCase() || status !== "ACTIVE" || r.leaseId === 0n || r.parent !== zeroAddress) throw new Error(`${a.name} is not an active top agent of this owner`);
}
const ta = agents.find((x) => x.name === S.treaty.a)!, tb = agents.find((x) => x.name === S.treaty.b)!;
const bond = BigInt(S.treaty.bond);
const commitment = (a: (typeof agents)[number], key: string) => {
  const k = agentLayer.parseTreatyKey(key);
  if (k.agent.toLowerCase() !== a.address.toLowerCase()) throw new Error("the treaty key belongs to another agent");
  return { k, c: agentLayer.termsCommitment(agentLayer.partyTag(agentLayer.handshakeKeyHash(handshakeSecretOf(BigInt(a.operatorKey))), k.salt), k.terms) };
};
const ca = commitment(ta, S.treaty.keyA), cb = commitment(tb, S.treaty.keyB);

// 1. The fleet.
const strainFleet = async (a: Address) => (await read<{ fleetId: bigint }>(A.Fleet!, fleetAbi, "strain", [a])).fleetId;
let fleetId = 0n;
for (let i = 1n, n = await read<bigint>(A.Fleet!, fleetAbi, "fleetCount"); i <= n; i++) {
  if ((await read<{ owner: Address }>(A.Fleet!, fleetAbi, "fleet", [i])).owner.toLowerCase() === me.toLowerCase()) { fleetId = i; break; }
}
if (!fleetId) {
  await send("launch", A.Fleet!, fleetAbi, [BigInt(S.fleet.seed), BigInt(S.fleet.ceiling)]);
  fleetId = await read<bigint>(A.Fleet!, fleetAbi, "fleetCount");
  if ((await read<{ owner: Address }>(A.Fleet!, fleetAbi, "fleet", [fleetId])).owner.toLowerCase() !== me.toLowerCase()) throw new Error("another fleet was launched at the same time; run again");
}
for (const a of agents) {
  if (await strainFleet(a.address)) log({ step: "addStrain", agent: a.name, already: true });
  else await send("addStrain", A.Fleet!, fleetAbi, [fleetId, a.address, zeroAddress, a.genome]);
}

// 2. Manifests.
for (const a of agents) {
  const m = agentLayer.manifestFromJson(a.manifest);
  if (m.agent.toLowerCase() !== a.address.toLowerCase()) throw new Error("the manifest belongs to another agent");
  const c = agentLayer.manifestCommitment(m);
  if ((await read<{ commitment: bigint }>(A.HerdGuard!, herdGuardAbi, "manifest", [a.address])).commitment === c) log({ step: "seal", agent: a.name, already: true });
  else await send("seal", A.HerdGuard!, herdGuardAbi, [a.address, c]);
}

// 3. The treaty. State 1 is an offer, 2 is signed.
type T = { state: number; a: { party: Address; commitment: bigint }; b: { party: Address; commitment: bigint } };
let id: bigint | null = null, state = 0;
for (const i of await read<readonly bigint[]>(A.TreatyDesk!, treatyDeskAbi, "treatiesOf", [ta.address])) {
  const t = await read<T>(A.TreatyDesk!, treatyDeskAbi, "treaty", [i]);
  if (t.a.commitment === ca.c && t.b.commitment === cb.c) [id, state] = [i, Number(t.state)];
}
async function fund(w: (typeof agents)[number]) {
  const has = await bal(w.address);
  if (has < bond) await send("transfer", usdg, erc20Abi, [w.address, bond - has]);
  if ((await read<bigint>(usdg, erc20Abi, "allowance", [w.address, A.TreatyDesk!])) < bond) await send("approve", usdg, erc20Abi, [A.TreatyDesk!, bond], w.wallet);
}
if (id === null) {
  await fund(ta);
  const now = (await pub.getBlock()).timestamp;
  await send("propose", A.TreatyDesk!, treatyDeskAbi, [{ counterparty: tb.address, commitmentA: ca.c, commitmentB: cb.c, bondA: bond, bondB: bond, period: S.treaty.period, periods: S.treaty.periods, offerUntil: now + 86_400n }], ta.wallet);
  for (const i of await read<readonly bigint[]>(A.TreatyDesk!, treatyDeskAbi, "treatiesOf", [ta.address])) if ((await read<T>(A.TreatyDesk!, treatyDeskAbi, "treaty", [i])).a.commitment === ca.c) id = i;
  state = 1;
}
if (state === 1) {
  await fund(tb);
  await send("sign", A.TreatyDesk!, treatyDeskAbi, [id!], tb.wallet);
} else log({ step: "treaty", already: state });

// What the pages read.
log({ fleetId, fleet: await read(A.Fleet!, fleetAbi, "fleet", [fleetId]), members: (await read<readonly Address[]>(A.Fleet!, fleetAbi, "membersOf", [fleetId])).length });
log({ treatyId: id, treaty: await read(A.TreatyDesk!, treatyDeskAbi, "treaty", [id!]) });
const hour = BigInt(Math.floor(Date.now() / 3_600_000));
for (const h of [hour, hour - 1n]) log({ roster: h, enrolled: await read<bigint>(A.HandshakeRoster!, handshakeRosterAbi, "sizeOf", [h]).catch((e) => String(e).slice(0, 60)) });
await balances();
log({ done: true });
