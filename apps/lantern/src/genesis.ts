// One-time Feldman VSS dealer (docs/18 section 7.3). Run once, offline. Prints, per member, the share
// secret to install in that member's own service, plus the public values for LanternRegistry.genesis.
// The polynomial lives only in memory and is overwritten before exit.
import { GRUMPKIN_N, mod, mul, G, randomFieldSecret } from "@atreid/veil";

const coeffs = [randomFieldSecret(), randomFieldSecret(), randomFieldSecret()]; // degree 2: 3 of 5
const f = (x: bigint) => mod(coeffs[0] + coeffs[1] * x + coeffs[2] * x * x, GRUMPKIN_N);
const pub = mul(coeffs[0], G);
const commitments = coeffs.map((c) => mul(c, G)); // Feldman: members check d_i*G against these
const members = [1n, 2n, 3n, 4n, 5n].map((i) => {
  const d = f(i);
  const P = mul(d, G);
  return { index: Number(i), shareSecret: "0x" + d.toString(16), sharePub: { x: String(P.x), y: String(P.y) } };
});
const out = {
  combinedPub: { x: String(pub.x), y: String(pub.y) },
  feldmanCommitments: commitments.map((c) => ({ x: String(c.x), y: String(c.y) })),
  members,
};
for (let i = 0; i < coeffs.length; i++) coeffs[i] = 0n;
// Write to stdout only when explicitly asked, so secrets do not land in CI logs.
if (process.env.LANTERN_GENESIS_CONFIRM !== "yes") {
  console.error("set LANTERN_GENESIS_CONFIRM=yes and redirect stdout to a protected file");
  process.exit(2);
}
process.stdout.write(JSON.stringify(out, null, 2) + "\n");
