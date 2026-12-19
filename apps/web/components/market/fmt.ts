// Display formatting for market values in WAD (bigint in, text out). Safe for client and server components.
import { WAD } from "@atreid/shared";
import { formatUnits } from "@/lib/format";

/** USD in WAD, for display: whole dollars with separators, or cents under 1,000. */
export function fmtUsd(v: string | bigint): string {
  const x = typeof v === "string" ? BigInt(v) : v;
  if (x >= 1_000_000n * WAD) return `$${formatUnits((x / 10_000n) * 10_000n, 24, 2)}M`;
  return `$${formatUnits(x, 18, x >= 1000n * WAD ? 0 : 2)}`;
}
/** A price in WAD with four significant digits below one dollar (memecoins trade at tiny prices). */
export function fmtPrice(v: string | bigint): string {
  const x = typeof v === "string" ? BigInt(v) : v;
  if (x === 0n) return "$0";
  if (x >= WAD) return `$${formatUnits(x, 18, 2, true)}`;
  const s = x.toString().padStart(18, "0");
  const lead = s.search(/[1-9]/);
  return `$0.${s.slice(0, lead)}${s.slice(lead, lead + 4).replace(/0+$/, "")}`;
}
export const pctBps = (bps: number | bigint) => `${(Number(bps) / 100).toFixed(Number(bps) % 100 === 0 ? 0 : 2)}%`;
