// One time testnet setup of the agent layer for the reference agents (docs/19 section 9). Safe to run again: every
// step checks the chain first. Testnet only (46630).
//   1. Each reference agent signs Accept; the reference owner registers it for its Lease, with its handshake key
//      and the reference policy hash.
//   2. The owner stores each Lease's logbook key commitment.
//   3. The owner appoints the reference Pilot for the tide keeper, with written limits and a small fee budget.
//   4. Bulkheads: one compartment under the index weaver, limited to three assets and 200 USDG an order.
//   5. Universal Cut: one throwaway agent is registered and cut, so the registry shows a real Cut.
// Env: RPC_URL, CHAIN_ID, ADDONS_JSON, OWNER_KEY, PILOT_ADDRESS, PILOT_BUDGET (USDG units), WEB_URL,
//      SETUP_AGENTS_JSON ([{name, leaseId, walletKey, operatorKey, viewKey}]), COMPARTMENT_KEY. No secret is logged.
import { createPublicClient, createWalletClient, erc20Abi, http, zeroAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { agentLayer, atreidChain } from "@atreid/sdk";
import { agentRegistryAbi, logbookAbi, pilotDeskAbi } from "@atreid/shared";
import { REFERENCE_POLICY, handshakeSecretOf } from "./helm.js";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

const chainId = Number(env("CHAIN_ID"));
if (chainId !== 46630) throw new Error("the agent layer setup runs on testnet 46630 only");
const chain = atreidChain(chainId);
const transport = http(env("RPC_URL"));
const pub = createPublicClient({ chain, transport });
if ((await pub.getChainId()) !== chainId) throw new Error("RPC_URL is not chain 46630");
const A = JSON.parse(env("ADDONS_JSON")) as Record<string, Address>;
const owner = createWalletClient({ chain, transport, account: privateKeyToAccount(env("OWNER_KEY") as Hex) });
const ownerAddr = owner.account.address;
const agents = JSON.parse(env("SETUP_AGENTS_JSON")) as { name: string; leaseId: string; walletKey: Hex; operatorKey: string; viewKey: string }[];
const web = process.env.WEB_URL ?? "";
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 3600);

async function send(fn: string, address: Address, abi: unknown, args: unknown[], from = owner) {
  const { request } = await pub.simulateContract({ address, abi: abi as never, functionName: fn as never, args: args as never, account: from.account });
  const hash = await from.writeContract(request as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${fn} failed: ${hash}`);
  log({ step: fn, tx: hash, gas: r.gasUsed });
  return hash;
}

async function register(agentKey: Hex, leaseId: bigint, handshakeKeyHash: bigint, policyHash: Hex, card: string) {
  const agentWallet = createWalletClient({ chain, transport, account: privateKeyToAccount(agentKey) });
  const agent = agentWallet.account.address;
  const st = agentLayer.statusName(Number(await pub.readContract({ address: A.AgentRegistry, abi: agentRegistryAbi, functionName: "statusOf", args: [agent] })));
  if (st !== "UNKNOWN") return log({ step: "register", agent, already: st });
  const d = deadline();
  const sig = await agentLayer.signAccept(agentWallet, chainId, A.AgentRegistry, { owner: ownerAddr, agent, leaseId, deadline: d });
  await send("register", A.AgentRegistry, agentRegistryAbi, [{ agent, leaseId, handshakeKeyHash, erc8004Id: 0n, policyHash, card, deadline: d }, sig]);
  return agent;
}

const policyHash = agentLayer.policyHashOf(REFERENCE_POLICY);
const byName: Record<string, Address> = {};
for (const a of agents) {
  const leaseId = BigInt(a.leaseId);
  const wallet = privateKeyToAccount(a.walletKey).address;
  byName[a.name] = wallet;
  const kh = agentLayer.handshakeKeyHash(handshakeSecretOf(BigInt(a.operatorKey)));
  await register(a.walletKey, leaseId, kh, policyHash, web ? `${web}/api/agents/${wallet}` : "");

  // 2. Logbook key commitment, once per Lease.
  if (A.Logbook) {
    const b = (await pub.readContract({ address: A.Logbook, abi: logbookAbi, functionName: "book", args: [leaseId] })) as { keyCommit: Hex };
    if (BigInt(b.keyCommit) === 0n) {
      await send("setKeyCommit", A.Logbook, logbookAbi, [leaseId, agentLayer.keyCommitOf(agentLayer.deriveLogKey(leaseId, BigInt(a.viewKey)))]);
    } else log({ step: "setKeyCommit", leaseId, already: true });
  }
}

// 3. The reference Pilot for the tide keeper.
const tide = byName["tide-keeper"];
if (A.PilotDesk && tide && process.env.PILOT_ADDRESS) {
  const pilot = process.env.PILOT_ADDRESS as Address;
  const pol = (await pub.readContract({ address: A.PilotDesk, abi: pilotDeskAbi, functionName: "policy", args: [tide] })) as agentLayer.Policy;
  const p = (await pub.readContract({ address: A.PilotDesk, abi: pilotDeskAbi, functionName: "pilot", args: [pilot] })) as { active: boolean };
  if (pol.pilot !== zeroAddress) log({ step: "appoint", already: pol.pilot });
  else if (!p.active) log({ step: "appoint", waiting: "the Pilot has not registered on the desk yet; run this again once it has" });
  else {
    const budget = BigInt(process.env.PILOT_BUDGET ?? "5000000");
    const usdg = (await pub.readContract({ address: A.PilotDesk, abi: pilotDeskAbi, functionName: "usdg" })) as Address;
    if (budget > 0n) await send("approve", usdg, erc20Abi, [A.PilotDesk, budget]);
    await send("appoint", A.PilotDesk, pilotDeskAbi, [tide, {
      pilot, pilotAboveUsdg: 50_000_000n, pilotInPreClose: true, pilotWhenClosed: true, maxOrderUsdg: 1_000_000_000n,
      assetMask: agentLayer.ALL_ASSETS, slashUsdg: 25_000_000n,
    }, budget]);
  }
}

// 4. Bulkheads: a compartment under the index weaver.
const weaver = byName["index-weaver"];
if (weaver && process.env.COMPARTMENT_KEY) {
  const cw = createWalletClient({ chain, transport, account: privateKeyToAccount(process.env.COMPARTMENT_KEY as Hex) });
  const st = agentLayer.statusName(Number(await pub.readContract({ address: A.AgentRegistry, abi: agentRegistryAbi, functionName: "statusOf", args: [cw.account.address] })));
  if (st !== "UNKNOWN") log({ step: "addCompartment", already: st });
  else {
    const rec = (await pub.readContract({ address: A.AgentRegistry, abi: agentRegistryAbi, functionName: "agent", args: [weaver] })) as { leaseId: bigint };
    const d = deadline();
    const sig = await agentLayer.signAccept(cw, chainId, A.AgentRegistry, { owner: ownerAddr, agent: cw.account.address, leaseId: rec.leaseId, deadline: d });
    await send("addCompartment", A.AgentRegistry, agentRegistryAbi, [{
      parent: weaver, agent: cw.account.address, assetMask: agentLayer.slotsMask([1, 2, 3]), maxOrderUsdg: 200_000_000n,
      expiresAt: BigInt(Math.floor(Date.now() / 1000) + 30 * 86_400), deadline: d,
    }, sig]);
  }
}

// 5. Universal Cut: register a throwaway agent and cut it. Its key is made here and dropped: it never needs to act.
const cuts = (await pub.readContract({ address: A.AgentRegistry, abi: agentRegistryAbi, functionName: "agentsOf", args: [ownerAddr] })) as Address[];
let hasCut = false;
for (const a of cuts) if (agentLayer.statusName(Number(await pub.readContract({ address: A.AgentRegistry, abi: agentRegistryAbi, functionName: "statusOf", args: [a] }))) === "CUT") hasCut = true;
if (!hasCut) {
  const k = generatePrivateKey();
  const throwaway = await register(k, 0n, 0n, `0x${"0".repeat(64)}`, "");
  if (throwaway) await send("cut", A.AgentRegistry, agentRegistryAbi, [throwaway]);
} else log({ step: "demo cut", already: true });

log({ done: true, agents: byName });
