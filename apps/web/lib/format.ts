// Formatting only. Money math stays bigint until this point (R14).
/** With pad, a value that has a fraction shows every maxFrac digit ("$182.40", not "$182.4"); whole values stay whole. */
export function formatUnits(v: string | bigint, decimals: number, maxFrac = 2, pad = false): string {
  const x = BigInt(v);
  const neg = x < 0n;
  const a = neg ? -x : x;
  const base = 10n ** BigInt(decimals);
  const whole = a / base;
  let frac = (a % base).toString().padStart(decimals, "0").slice(0, maxFrac).replace(/0+$/, "");
  if (pad && frac) frac = frac.padEnd(maxFrac, "0");
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${w}${frac ? "." + frac : ""}`;
}

export const usdg = (v: string | bigint, frac = 0) => `${formatUnits(v, 6, frac)} USDG`;
export const usd = (wadV: string | bigint, frac = 0) => `$${formatUnits(wadV, 18, frac, true)}`;
export const pct = (wadV: string | bigint, frac = 1) => {
  const x = BigInt(wadV);
  if (x >= 10n * 10n ** 18n) return "999%+";
  return `${formatUnits(x * 100n, 18, frac)}%`;
};
export const bps = (b: number) => `${(b / 100).toFixed(b % 100 ? 1 : 0)}%`;

export function duration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
  return h > 0 ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

export const ago = (iso: string, now: number) => `${duration(now - Date.parse(iso))} ago`;
export const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;
