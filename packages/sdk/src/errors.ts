// docs/10 SDK rules 1 and 5: rule violations and contract errors become named classes with plain reasons.
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, ChainMismatchError, decodeErrorResult, type Abi, type Hex } from "viem";
import {
  shieldedPoolAbi, anchorVaultAbi, leaseRegistryAbi, creditRegistryAbi, batchSettlerAbi, riskEngineAbi, priceEpochsAbi,
  lanternRegistryAbi, oracleRouterAbi, insuranceFundAbi, uniswapV3AdapterAbi, atreidConfigAbi, marketCalendarAbi,
} from "@atreid/shared";

export class AtreidRuleError extends Error {
  constructor(public code: string, reason: string) {
    super(reason);
    this.name = "AtreidRuleError";
  }
}

const PLAIN: Record<string, string> = {
  StalePrice: "A price feed is stale. Actions with that asset are paused.",
  LeaseFrozen: "This Lease is frozen. It can only repay, prove health, or withdraw with zero debt.",
  LeaseLapsed: "This Lease has lapsed. Only a reel-in can act on it now.",
  CreditLineExceeded: "Borrow blocked. The amount is above the credit line for this tier.",
  InsufficientLiquidity: "The vault does not have enough idle USDG right now.",
  EpochMismatch: "A new price epoch opened. Rebuild the proof against the current epoch.",
  UnknownRoot: "The note tree moved too far. Rescan and rebuild the proof.",
  NullifierUsed: "This note was already spent. Rescan your notes.",
  BatchClosed: "This batch is closed. Your trade will go into the next one.",
  BatchCapExceeded: "This batch is full. Try the next one.",
  Paused: "This action is paused right now.",
  InvalidProof: "The proof did not verify.",
  ParamsMismatch: "The stated debt is below the live debt. Rebuild with fresh numbers.",
};

export class AtreidContractError extends Error {
  constructor(public errorName: string, public args: readonly unknown[]) {
    super(PLAIN[errorName] ?? errorName);
    this.name = errorName;
  }
}

/** A transaction that was sent but did not succeed: reverted onchain, or no receipt before the timeout. */
export class AtreidTxError extends Error {
  constructor(public hash: Hex, public code: "Reverted" | "Timeout") {
    super(code === "Reverted" ? "The transaction was mined but reverted. Nothing changed. Rescan and try again." : "No receipt yet. Check the transaction on the explorer before trying again.");
    this.name = "AtreidTxError";
  }
}

// Every custom error of every Atreid contract. A call into the pool can revert inside the vault or the registry, and
// the caller's ABI then lacks that error: decoding against all of them still gives it a name.
const ALL_ERRORS: Abi = (() => {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const abi of [shieldedPoolAbi, anchorVaultAbi, leaseRegistryAbi, creditRegistryAbi, batchSettlerAbi, riskEngineAbi, priceEpochsAbi, lanternRegistryAbi, oracleRouterAbi, insuranceFundAbi, uniswapV3AdapterAbi, atreidConfigAbi, marketCalendarAbi] as readonly (readonly { type: string; name?: string; inputs?: readonly { type: string }[] }[])[]) {
    for (const item of abi) {
      if (item.type !== "error") continue;
      const sig = `${item.name}(${(item.inputs ?? []).map((i) => i.type).join(",")})`;
      if (!seen.has(sig)) (seen.add(sig), out.push(item));
    }
  }
  return out as Abi;
})();

/** Decodes raw revert data against every Atreid error. Undefined when it is not one of them. */
export function decodeAtreidError(data: Hex | undefined): { errorName: string; args: readonly unknown[] } | undefined {
  if (!data || data === "0x") return undefined;
  try {
    const d = decodeErrorResult({ abi: ALL_ERRORS, data });
    return { errorName: d.errorName, args: (d.args ?? []) as readonly unknown[] };
  } catch {
    return undefined;
  }
}

export function mapError(e: unknown): Error {
  if (e instanceof AtreidRuleError || e instanceof AtreidContractError || e instanceof AtreidTxError) return e;
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError || (x as { code?: number }).code === 4001)) {
      return new AtreidRuleError("UserRejected", "Cancelled in the wallet. Nothing was sent.");
    }
    if (e.walk((x) => x instanceof ChainMismatchError)) {
      return new AtreidRuleError("WrongChain", "The wallet is on another network. Switch it back and try again.");
    }
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) {
      if (r.data?.errorName) return new AtreidContractError(r.data.errorName, r.data.args ?? []);
      const d = decodeAtreidError(r.raw);
      if (d) return new AtreidContractError(d.errorName, d.args);
    }
  }
  return e instanceof Error ? e : new Error(String(e));
}
