#!/usr/bin/env node
// @atreid/mcp over stdio. Env: ATREID_LEASE_ID, ATREID_RPC_URL, ATREID_API_URL, ATREID_CHAIN_ID,
// ATREID_ADDRESSES (JSON), optional ATREID_OPERATOR_KEY, ATREID_LEASE_SECRET, ATREID_VIEW_KEY,
// ATREID_PROVER_URL, ATREID_WALLET_KEY, ATREID_ALLOW_WRITES. Never returns keys or the Lease secret.
// Agent layer (docs/19, testnet): ATREID_ADDONS_JSON names AgentRegistry and HandshakeGate; with ATREID_HELM=1 every
// veil_trade goes through a Helm (registry, scope, policy, tide and Pilot checks) before a proof is made.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { agentLayer, createAtreid, type VeilAccount } from "@atreid/sdk";
import { REPLAY_ANSWER_TYPES, replayAnswerDomain } from "@atreid/shared";
import type { Address } from "viem";
import { TOOLS, LIMITS, callTool, writesAllowed, type Backend } from "./tools.js";

const env = process.env;
const leaseId = BigInt(env.ATREID_LEASE_ID ?? "0");
const atreid = createAtreid({
  chainId: Number(env.ATREID_CHAIN_ID ?? 4663),
  rpcUrl: env.ATREID_RPC_URL ?? "",
  apiUrl: env.ATREID_API_URL ?? "",
  addresses: JSON.parse(env.ATREID_ADDRESSES ?? "{}"),
  proverUrl: env.ATREID_PROVER_URL,
});
const canWrite = writesAllowed(env);
let veil: VeilAccount | undefined;
async function v() {
  if (!veil) {
    if (!env.ATREID_LEASE_SECRET || !env.ATREID_VIEW_KEY || !env.ATREID_OPERATOR_KEY) throw new Error("Private tools need the operator key, Lease secret and view key.");
    veil = await atreid.veil.fromKeys({ leaseId, signerSecret: BigInt(env.ATREID_OPERATOR_KEY), role: 1, leaseSecret: BigInt(env.ATREID_LEASE_SECRET), viewKey: BigInt(env.ATREID_VIEW_KEY) });
  }
  return veil;
}
const wallet = () => createWalletClient({ account: privateKeyToAccount(env.ATREID_WALLET_KEY as Hex), transport: http(env.ATREID_RPC_URL) });

const addons = JSON.parse(env.ATREID_ADDONS_JSON ?? "{}") as Record<string, Address>;
const coreAddrs = JSON.parse(env.ATREID_ADDRESSES ?? "{}") as Record<string, Address>;
let helm: agentLayer.Helm | undefined;
async function helmOrNone(): Promise<agentLayer.Helm | undefined> {
  if (env.ATREID_HELM !== "1" || !addons.AgentRegistry || !env.ATREID_WALLET_KEY) return undefined;
  if (!helm) {
    const w = wallet();
    const calendar = (await atreid.client.readContract({ address: coreAddrs.epochs, abi: [{ type: "function", name: "calendar", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const, functionName: "calendar" })) as Address;
    const policy = JSON.parse(env.ATREID_HELM_POLICY ?? "null") as agentLayer.HelmPolicy | null;
    if (!policy) throw new Error("ATREID_HELM=1 needs ATREID_HELM_POLICY (the policy JSON whose hash the owner stored).");
    const logbook = addons.Logbook && env.ATREID_VIEW_KEY
      ? new agentLayer.LogbookWriter({ client: atreid.client as never, wallet: w, logbook: addons.Logbook, leaseId, logKey: agentLayer.deriveLogKey(leaseId, BigInt(env.ATREID_VIEW_KEY)) })
      : undefined;
    helm = new agentLayer.Helm({
      client: atreid.client as never, wallet: w, chainId: Number(env.ATREID_CHAIN_ID ?? 4663), agent: w.account.address, leaseId,
      addresses: { registry: addons.AgentRegistry, calendar, epochs: coreAddrs.epochs, pilotDesk: addons.PilotDesk, orders: addons.StandingOrders },
      policy, pilot: env.ATREID_PILOT_URL ? new agentLayer.PilotClient(env.ATREID_PILOT_URL) : undefined, logbook,
    });
  }
  return helm;
}

async function replayApi(path: string, body?: unknown): Promise<unknown> {
  if (!env.ATREID_API_URL) throw new Error("Replays need ATREID_API_URL.");
  const res = await fetch(`${env.ATREID_API_URL.replace(/\/$/, "")}/api/replay/cases${path}`, {
    signal: AbortSignal.timeout(20_000),
    ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const out = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new Error(out?.error ?? (res.status === 404 ? "No such replay case." : `The replay API answered ${res.status}.`));
  return out;
}

const backend: Backend = {
  system: () => atreid.system(),
  lease: () => atreid.lease(leaseId),
  history: async () => (await atreid.lease(leaseId)).activity,
  veilStatus: async () => (await v()).status(),
  quoteTrade: async (a) => (await v()).quoteTrade(a),
  quoteBorrow: async (a) => (await v()).quoteBorrow(a.amount),
  trade: async (a) => {
    const h = await helmOrNone();
    if (!h) return (await v()).trade(wallet(), a);
    const snap = await atreid.snapshot();
    const orderUsdg = a.slotIn === 0 ? a.amountIn : (a.amountIn * snap.market.prices[a.slotIn]) / 10n ** BigInt(snap.params.decimals[a.slotIn]) / 10n ** 12n;
    const out = await h.steer(
      { slot: a.slotIn === 0 ? a.slotOut : a.slotIn, buy: a.slotIn === 0, reduce: a.slotIn !== 0, orderUsdg, reason: "trade requested through MCP" },
      async () => (await v()).trade(wallet(), a),
    );
    return out.verdict.ok ? out.result : { refusedByHelm: out.verdict.code, reason: out.verdict.reason };
  },
  borrow: async (a) => ({ tx: await (await v()).borrow(wallet(), a.amount) }),
  repay: async (a) => ({ tx: await (await v()).repay(wallet(), a.amount) }),
  proveHealth: async () => (await v()).proveHealth(wallet()),
  claim: async () => ({ txs: await (await v()).claimFills(wallet()) }),
  agentStatus: async (a) => {
    if (!addons.AgentRegistry) throw new Error("ATREID_ADDONS_JSON does not name AgentRegistry on this network.");
    const r = await agentLayer.readAgent(atreid.client as never, addons.AgentRegistry, a.agent as Address);
    return { agent: a.agent, status: r.status, owner: r.owner, leaseId: r.leaseId, parent: r.parent, cutAt: r.cutAt, expiresAt: r.expiresAt };
  },
  handshakeVerify: async (a) => {
    if (!addons.HandshakeGate) throw new Error("ATREID_ADDONS_JSON does not name HandshakeGate on this network.");
    const sp = agentLayer.decodePresentation(a.presentation);
    return { valid: await agentLayer.verifyPresentation(atreid.client as never, addons.HandshakeGate, sp), terms: { minTier: sp.presentation.minTier, freshAfter: sp.presentation.freshAfter, requireClean: sp.presentation.requireClean, epoch: sp.presentation.epoch } };
  },
  replayCase: (a) => replayApi(a.hash ? `/${a.hash}` : ""),
  replayAnswer: async (a) => {
    const result = (await replayApi(`/${a.hash}/answers`, { actions: a.actions })) as { done: boolean; engine: number; actions?: string };
    if (!a.submit) return result;
    if (!result.done || !result.actions) return { ...result, submitted: false, why: "The case is not finished." };
    if (!env.ATREID_WALLET_KEY) return { ...result, submitted: false, why: "ATREID_WALLET_KEY is not set." };
    const account = privateKeyToAccount(env.ATREID_WALLET_KEY as Hex);
    const signature = await account.signTypedData({
      domain: replayAnswerDomain(Number(env.ATREID_CHAIN_ID ?? 4663)), types: REPLAY_ANSWER_TYPES, primaryType: "ReplayAnswer",
      message: { caseHash: a.hash as Hex, actions: result.actions, board: "agents", engine: result.engine },
    });
    const board = await replayApi(`/${a.hash}/board`, { actions: result.actions, board: "agents", wallet: account.address, signature });
    return { ...result, submitted: true, board };
  },
};

const server = new McpServer({ name: "atreid", version: "0.1.0" });
for (const t of TOOLS) {
  server.registerTool(t.name, { description: `${t.description} ${LIMITS}`, inputSchema: t.schema }, async (args: Record<string, unknown>) => {
    const r = await callTool(backend, t.name, args ?? {}, canWrite);
    return { content: [{ type: "text" as const, text: r.text }], isError: r.isError };
  });
}
await server.connect(new StdioServerTransport());
