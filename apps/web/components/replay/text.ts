// Words for moves and results, shared by the game, the page and the share card.
import { answerReplay, replayCopy as k, letterOf, type ReplayCase, type ReplayResult } from "@atreid/shared";

/** "s2-50" as a sentence. `name` gives an asset's label: its letter during play, its ticker after. */
export function moveText(code: string, name: (i: number) => string = (i) => letterOf(i)): string {
  const m = /^([hsbr])(\d+)?(?:-(\d+))?$/.exec(code);
  if (!m || m[1] === "h") return k.act.hold;
  if (m[1] === "r") return k.act.repay(Number(m[2]));
  return (m[1] === "s" ? k.act.sell : k.act.buy)(name(Number(m[2])), Number(m[3]));
}

/** End equity as a share of the start, whole percent. */
export const keptPct = (end: string, start: string): string => `${(BigInt(end) * 100n) / (BigInt(start) || 1n)}%`;
const share1 = (end: string, start: string): string => `${(Number((BigInt(end) * 1_000n) / (BigInt(start) || 1n)) / 10).toFixed(1)}%`;
/** With debt the question is whether the Lease survived; without debt, who ended with more. */
export const resultText = (r: ReplayResult): string =>
  r.debt ? k.shareResult(r.you.snappedDay, keptPct(r.you.endEquityUsd, r.startEquityUsd)) : k.shareAgainst(share1(r.you.endEquityUsd, r.startEquityUsd), share1(r.agent.endEquityUsd, r.startEquityUsd));
export function verdict(r: ReplayResult): string {
  if (r.debt) return r.you.snappedDay === null ? k.result.survived : k.result.snapped(r.you.snappedDay);
  const [a, b] = [BigInt(r.you.endEquityUsd), BigInt(r.agent.endEquityUsd)];
  const gap = a > b ? a - b : b - a;
  return gap * 1_000n <= b ? k.result.even : a > b ? k.result.ahead : k.result.behind; // within 0.1% is even
}

/** A finished run from the `a` of a shared link. The result is computed here, so a link can't claim a false one. */
export function sharedResult(c: ReplayCase, a: string | undefined): ReplayResult | null {
  const r = a ? answerReplay(c, a) : null;
  return r?.done ? r : null;
}
