// Harbor Pilot (docs/19 section 7): the second key in dangerous water. The Helm asks the appointed Pilot to
// co-sign an intent; the Pilot answers with an EIP-712 Approval or a refusal. Fees settle with agent receipts.
import { keccak256, encodeAbiParameters, recoverTypedDataAddress, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { pilotDeskAbi } from "@atreid/shared";

export const pilotDomain = (chainId: number, desk: Address) => ({ name: "Atreid PilotDesk", version: "1", chainId, verifyingContract: desk }) as const;

export const APPROVAL_TYPES = {
  Approval: [
    { name: "agent", type: "address" },
    { name: "intentHash", type: "bytes32" },
    { name: "slot", type: "uint8" },
    { name: "buy", type: "bool" },
    { name: "orderUsdg", type: "uint128" },
    { name: "tideState", type: "uint8" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export const RECEIPT_TYPES = {
  Receipt: [
    { name: "agent", type: "address" },
    { name: "pilot", type: "address" },
    { name: "toNonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export type Approval = { agent: Address; intentHash: Hex; slot: number; buy: boolean; orderUsdg: bigint; tideState: number; nonce: bigint; deadline: bigint };
export type Receipt = { agent: Address; pilot: Address; toNonce: bigint; deadline: bigint };
export type Policy = {
  pilot: Address; pilotAboveUsdg: bigint; pilotInPreClose: boolean; pilotWhenClosed: boolean; maxOrderUsdg: bigint;
  assetMask: bigint; slashUsdg: bigint; budget: bigint; settledNonce: bigint;
};

/** A stable hash of what the agent wants to do, so the approval cannot be reused for another trade. */
export const intentHashOf = (i: { agent: Address; slot: number; buy: boolean; orderUsdg: bigint; nonce: bigint; reason: string }): Hex =>
  keccak256(encodeAbiParameters(
    [{ type: "string" }, { type: "address" }, { type: "uint8" }, { type: "bool" }, { type: "uint128" }, { type: "uint64" }, { type: "bytes32" }],
    ["atreid.intent.v1", i.agent, i.slot, i.buy, i.orderUsdg, i.nonce, keccak256(new TextEncoder().encode(i.reason))],
  ));

export async function signApproval(wallet: WalletClient, chainId: number, desk: Address, a: Approval): Promise<Hex> {
  if (!wallet.account) throw new Error("the pilot wallet has no account");
  return wallet.signTypedData({ account: wallet.account, domain: pilotDomain(chainId, desk), types: APPROVAL_TYPES, primaryType: "Approval", message: a });
}

export async function signReceipt(wallet: WalletClient, chainId: number, desk: Address, r: Receipt): Promise<Hex> {
  if (!wallet.account) throw new Error("the agent wallet has no account");
  return wallet.signTypedData({ account: wallet.account, domain: pilotDomain(chainId, desk), types: RECEIPT_TYPES, primaryType: "Receipt", message: r });
}

export const approvalSigner = (chainId: number, desk: Address, a: Approval, signature: Hex): Promise<Address> =>
  recoverTypedDataAddress({ domain: pilotDomain(chainId, desk), types: APPROVAL_TYPES, primaryType: "Approval", message: a, signature });

export const receiptSigner = (chainId: number, desk: Address, r: Receipt, signature: Hex): Promise<Address> =>
  recoverTypedDataAddress({ domain: pilotDomain(chainId, desk), types: RECEIPT_TYPES, primaryType: "Receipt", message: r, signature });

export async function readPolicy(client: PublicClient, desk: Address, agent: Address): Promise<Policy> {
  return (await client.readContract({ address: desk, abi: pilotDeskAbi, functionName: "policy", args: [agent] })) as Policy;
}

export async function needsPilot(client: PublicClient, desk: Address, agent: Address, slot: number, orderUsdg: bigint, tideState: number): Promise<boolean> {
  return (await client.readContract({ address: desk, abi: pilotDeskAbi, functionName: "needsPilot", args: [agent, slot, orderUsdg, tideState] })) as boolean;
}

/** What a Pilot can see: the intent and public facts. Never the portfolio. */
export type CosignRequest = { chainId: number; approval: Approval; leaseId: string; reason: string };
export type CosignReply = { ok: true; signature: Hex } | { ok: false; reason: string };

const enc = (a: Approval) => ({ ...a, orderUsdg: a.orderUsdg.toString(), nonce: a.nonce.toString(), deadline: a.deadline.toString() });
export const decodeApproval = (j: Record<string, unknown>): Approval => ({
  agent: j.agent as Address, intentHash: j.intentHash as Hex, slot: Number(j.slot), buy: Boolean(j.buy), orderUsdg: BigInt(String(j.orderUsdg)),
  tideState: Number(j.tideState), nonce: BigInt(String(j.nonce)), deadline: BigInt(String(j.deadline)),
});

/** HTTP client for a Pilot service (apps/pilot). */
export class PilotClient {
  constructor(private url: string, private timeoutMs = 15_000) {}

  async cosign(req: CosignRequest): Promise<CosignReply> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const r = await fetch(`${this.url}/cosign`, {
        method: "POST", headers: { "content-type": "application/json" }, signal: ctl.signal,
        body: JSON.stringify({ chainId: req.chainId, approval: enc(req.approval), leaseId: req.leaseId, reason: req.reason }),
      });
      const j = (await r.json()) as { signature?: Hex; reason?: string };
      return r.ok && j.signature ? { ok: true, signature: j.signature } : { ok: false, reason: j.reason ?? `pilot answered ${r.status}` };
    } catch (e) {
      return { ok: false, reason: e instanceof Error && e.name === "AbortError" ? "the pilot did not answer in time" : "the pilot could not be reached" };
    } finally {
      clearTimeout(t);
    }
  }

  async receipt(r: Receipt, signature: Hex): Promise<boolean> {
    try {
      const res = await fetch(`${this.url}/receipt`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ receipt: { ...r, toNonce: r.toNonce.toString(), deadline: r.deadline.toString() }, signature }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
