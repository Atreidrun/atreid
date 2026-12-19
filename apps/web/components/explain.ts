// Errors in plain words (docs/17 section 4: what happened, then what to do). Works on SDK errors, viem errors and
// wallet errors by name and code, so it loads without viem. The raw message only ever shows as a detail.
import { actionsCopy, copy } from "@atreid/shared";
import { chainNameOf } from "./lenderView";

const E = actionsCopy.errors;
type Err = { name?: string; code?: string | number; errorName?: string; message?: string; shortMessage?: string; hash?: string; cause?: unknown; data?: { errorName?: string } };

const RULES: Record<string, string> = {
  UserRejected: E.rejected,
  NoWallet: E.noWallet,
  NoAccount: actionsCopy.wallet.noAccount,
  ProofFailed: E.proofFailed,
  TierNotQualified: E.tierNotQualified,
  NoNote: E.noNote,
  NotOwner: E.notOwner,
  IndexUnavailable: E.indexBehind,
  IndexGap: E.indexBehind,
  NoteSlots: E.noteSlots,
  NoSet: E.noSet,
  NotIndexed: E.notIndexed,
  LeaseIdMoved: E.leaseIdMoved,
  BadOperator: E.badOperator,
  RepayTooLarge: E.repayTooLarge,
  InvalidAmount: E.invalidAmount,
  WithdrawNotAllowed: E.withdrawBlocked,
  NotEmpty: E.notEmpty,
  HasDebt: actionsCopy.contract.HasDebt,
  NothingToClaim: actionsCopy.owner.claimNothing,
};

function chainOf(e: unknown): Err[] {
  const out: Err[] = [];
  let x = e as Err | undefined;
  for (let i = 0; x && typeof x === "object" && i < 12; i++) {
    out.push(x);
    x = x.cause as Err | undefined;
  }
  return out;
}

/** A plain sentence for any error, plus the raw first line as an optional detail. */
export function explainError(e: unknown, chainId?: number): { text: string; detail?: string; hash?: string } {
  const all = chainOf(e);
  const top = all[0] ?? {};
  const raw = (top.shortMessage ?? top.message ?? String(e)).split("\n")[0].slice(0, 240);
  const out = (text: string) => ({ text, detail: raw && raw !== text ? raw : undefined, hash: top.hash });
  if (all.some((x) => x.name === "WalletChangedError")) return out(E.walletChanged);
  if (all.some((x) => x.name === "UserRejectedRequestError" || x.code === 4001 || x.code === "UserRejected")) return out(E.rejected);
  if (top.name === "AtreidTxError") return out(top.code === "Timeout" ? E.timeout : E.reverted);
  if (all.some((x) => x.name === "ChainMismatchError" || x.code === "WrongChain")) return out(E.wrongNetwork(chainNameOf(chainId ?? 0)));
  // Contract errors: AtreidContractError carries errorName; a raw viem revert carries data.errorName.
  for (const x of all) {
    const name = x.errorName ?? x.data?.errorName;
    if (name) return out(actionsCopy.contract[name] ?? E.unknown);
  }
  if (top.name === "AtreidRuleError" && typeof top.code === "string") {
    if (top.code === "BorrowNotAllowed") {
      const m = top.message ?? "";
      return out(m === copy.errors.lowTide ? copy.errors.lowTide : /credit line/i.test(m) ? actionsCopy.contract.CreditLineExceeded : copy.errors.borrowBlocked);
    }
    if (top.code === "TradeNotAllowed") return out(copy.errors.borrowBlocked);
    // These carry a sentence written for people already (copy or a server answer).
    if (top.code === "NotYet" || top.code === "WrongChain" || top.code === "Plain") return { text: top.message ?? E.unknown };
    if (RULES[top.code]) return out(RULES[top.code]);
  }
  if (all.some((x) => x.name === "InsufficientFundsError")) return out(E.noGas);
  if (all.some((x) => x.name === "HttpRequestError" || x.name === "TimeoutError" || x.name === "TypeError" && /fetch/i.test(x.message ?? ""))) return out(E.network);
  if (/inputs do not satisfy the circuit|proof could not be built/i.test(raw)) return out(E.proofFailed);
  return out(E.unknown);
}
