// Duties next to trading (docs/21), off unless their variable is set: prove the running period of every treaty this
// agent signed, and renew its immunity proof when the list changed. Both send nothing when there is nothing to do.
// Env: AGENT_TREATY_KEYS (JSON array of treaty key files), AGENT_MANIFEST (the manifest file). Both stay private.
import { herdGuardAbi } from "@atreid/shared";
import { agentLayer, type ProveFn } from "@atreid/sdk";
import type { Address, PublicClient, WalletClient } from "viem";

export type DutyCtx = {
  client: PublicClient; wallet: WalletClient; addrs: Record<string, Address>; core: Record<string, Address>; secret: bigint; prove: ProveFn;
  log: (o: Record<string, unknown>) => void; env?: Record<string, string | undefined>;
};

/** The last thing said about each treaty. Waiting for the roster takes hours, so the same refusal is logged once. */
const said = new Map<bigint, string>();
export function isNews(r: { id: bigint; ok: boolean; note: string }): boolean {
  const news = r.ok || said.get(r.id) !== r.note;
  said.set(r.id, r.note);
  return news;
}

export function dutiesFromEnv(env: Record<string, string | undefined> = process.env): { keys: agentLayer.TreatyKey[]; manifest: agentLayer.Manifest | null } {
  const raw = env.AGENT_TREATY_KEYS ? (JSON.parse(env.AGENT_TREATY_KEYS) as unknown[]) : [];
  if (!Array.isArray(raw)) throw new Error("AGENT_TREATY_KEYS must be a JSON array of treaty key files");
  return { keys: raw.map((x) => agentLayer.parseTreatyKey(typeof x === "string" ? x : JSON.stringify(x))), manifest: env.AGENT_MANIFEST ? agentLayer.manifestFromJson(env.AGENT_MANIFEST) : null };
}

export async function duties(c: DutyCtx): Promise<void> {
  const { keys, manifest } = dutiesFromEnv(c.env);
  const a = c.addrs;
  if (keys.length && a.TreatyDesk) {
    const addresses = { registry: a.AgentRegistry!, roster: a.HandshakeRoster!, gate: a.HandshakeGate!, leases: c.core.leases!, credit: c.core.credit! };
    const fromBlock = BigInt((a.AgentLayerFromBlock as unknown as string | number | undefined) ?? 0);
    // The wallet that signed a treaty can be another one than the agent's, so both are looked up.
    const parties = new Set([c.wallet.account!.address, ...(c.env ?? process.env).AGENT_TREATY_PARTIES?.split(",").map((x) => x.trim() as Address).filter(Boolean) ?? []]);
    for (const party of parties) {
      for (const r of await agentLayer.keepTreaties({ client: c.client, wallet: c.wallet, desk: a.TreatyDesk, party, addresses, secret: c.secret, keys, prove: c.prove, fromBlock })) if (isNews(r)) c.log({ action: "treaty", ...r });
    }
  }
  if (manifest && a.HerdGuard) {
    const read = (functionName: "isImmune") => c.client.readContract({ address: a.HerdGuard!, abi: herdGuardAbi, functionName, args: [manifest.agent] });
    if (await read("isImmune")) return;
    const { threats } = await agentLayer.readList(c.client, a.HerdGuard);
    if (!threats.length) return;
    // A listed part throws here, before any proof. The answer stays in this log.
    const proof = await agentLayer.proveImmunity({ client: c.client, guard: a.HerdGuard, manifest, prove: c.prove });
    const { request } = await c.client.simulateContract({ address: a.HerdGuard, abi: herdGuardAbi, functionName: "prove", args: [manifest.agent, proof], account: c.wallet.account! });
    const rc = await c.client.waitForTransactionReceipt({ hash: await c.wallet.writeContract(request as never) });
    c.log({ action: "immunity", ok: rc.status === "success", entries: threats.length });
  }
}
