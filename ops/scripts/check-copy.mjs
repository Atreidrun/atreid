import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const BANNED = [/—/, /–/, /guaranteed/i, /risk-free/i, /safe yield/i, /can't lose/i, /\binsured\b/i, /\banonymous\b/i, /untraceable/i, /fully private/i];
const roots = ["packages/shared/src/copy", "apps/web/app", "apps/web/components", "apps/web/content", "apps/web/lib"];
let bad = 0;
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else { const t = readFileSync(p, "utf8"); for (const r of BANNED) if (r.test(t)) { console.error(`${p}: ${r}`); bad++; } } } };
roots.forEach(walk);
if (bad) process.exit(1);
console.log("check-copy ok");
