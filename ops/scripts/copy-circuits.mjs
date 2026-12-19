// Copies compiled circuits into apps/web/public/circuits for browser proving. Missing artifacts are
// reported, not faked: proof buttons then fail with a plain error until `nargo compile --workspace` ran.
import { existsSync, mkdirSync, readdirSync, copyFileSync } from "node:fs";

const src = new URL("../../packages/circuits/target/", import.meta.url);
const dst = new URL("../../apps/web/public/circuits/", import.meta.url);
mkdirSync(dst, { recursive: true });
if (!existsSync(src)) {
  console.log("copy-circuits: no compiled circuits yet (packages/circuits/target missing)");
  process.exit(0);
}
let n = 0;
for (const f of readdirSync(src)) if (f.endsWith(".json")) (copyFileSync(new URL(f, src), new URL(f, dst)), n++);
console.log(`copy-circuits: ${n} circuits copied`);