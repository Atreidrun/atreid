// Generates packages/shared/test-vectors/math.json: 200+ cases from math.ts (the reference).
// Solidity (contracts/test/unit/AtreidMathVectors.t.sol) and Noir tests check the same file.
import { writeFileSync } from "node:fs";
import { assetValue, debtUsd, risk, WAD } from "../../packages/shared/src/math.js";

let seed = 0x7e7a2n;
const rnd = (max: bigint) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n); return seed % max; };
const cases: unknown[] = [];

// Worked example from docs/05 section 7 first.
const fixed = [
  { bal: 10n * WAD, price: 180n * WAD, dec: 18, usdg: 500_000_000n, debt: 900_000_000n },
  { bal: 10n * WAD, price: 120n * WAD, dec: 18, usdg: 500_000_000n, debt: 900_000_000n },
  { bal: 10n * WAD, price: 95n * WAD, dec: 18, usdg: 500_000_000n, debt: 900_000_000n },
  { bal: 0n, price: 1n, dec: 18, usdg: 0n, debt: 0n },
  { bal: 0n, price: 100n * WAD, dec: 18, usdg: 0n, debt: 1n },
  { bal: 1n, price: 1n, dec: 18, usdg: 1n, debt: 1n },
];
const gen = () => ({
  bal: rnd(10n ** 24n), price: rnd(10n ** 22n) + 1n, dec: [6, 8, 18][Number(rnd(3n))],
  usdg: rnd(10n ** 12n), debt: rnd(10n ** 12n),
});
for (const x of [...fixed, ...Array.from({ length: 200 }, gen)]) {
  const ltvOpen = 5000n, ltOpen = 6500n, usdgLtv = 9500n;
  const v = assetValue(x.bal, x.price, x.dec);
  const u = assetValue(x.usdg, WAD, 6);
  const d = debtUsd(x.debt, WAD, 6);
  const r = risk({ values: [v, u], ltvBps: [ltvOpen, usdgLtv], ltBps: [ltOpen, usdgLtv], debtUsd: d });
  cases.push({
    input: { balance: String(x.bal), priceWad: String(x.price), decimals: x.dec, usdg: String(x.usdg), debtUsdg: String(x.debt) },
    output: { value: String(v), usdgValue: String(u), debtUsd: String(d), ...Object.fromEntries(Object.entries(r).map(([k, b]) => [k, String(b)])) },
  });
}
writeFileSync(new URL("../../packages/shared/test-vectors/math.json", import.meta.url), JSON.stringify({ params: { ltvBps: [5000, 9500], ltBps: [6500, 9500] }, cases }, null, 2) + "\n");
console.log(`${cases.length} vectors`);
