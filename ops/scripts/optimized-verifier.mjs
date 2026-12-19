// Writes the bb `--optimized` Solidity verifier for a circuit from bb.js, for machines without the native bb.
// bb.js only prints the plain verifier. Two optimized verifiers of the same circuit size differ only in the
// verification key and the number of public inputs, so a committed one serves as the template. `check` proves that:
// it must rebuild every committed verifier of that size byte for byte.
//   node optimized-verifier.mjs check <template.sol> <template-plain.sol> [<committed.sol> <plain.sol>]...
//   node optimized-verifier.mjs write <template.sol> <template-plain.sol> <plain.sol> <out.sol>
import { readFileSync, writeFileSync } from "node:fs";

const read = (f) => readFileSync(f, "utf8").replace(/\r/g, "");
const constant = (s, n) => s.match(new RegExp(`uint256 constant ${n} = (\\w+);`))?.[1];
/** Commitment name to [x, y] from the plain verifier's key. */
const points = (s) => Object.fromEntries([...s.matchAll(/(\w+): Honk\.G1Point\(\{\s*x: uint256\((0x[0-9a-f]{64})\),\s*y: uint256\((0x[0-9a-f]{64})\)\s*\}\)/g)].map((m) => [m[1], [m[2], m[3]]]));

/** Where the template stores each key point. `build` checks every one against the template's own plain verifier. */
const LOC = {
  Q_L: "ql", Q_R: "qr", Q_O: "qo", Q_4: "q4", Q_M: "qm", Q_C: "qc", Q_LOOKUP: "qLookup", Q_ARITH: "qArith", Q_DELTA_RANGE: "qDeltaRange",
  Q_ELLIPTIC: "qElliptic", Q_MEMORY: "qMemory", Q_NNF: "qNnf", Q_POSEIDON_2_EXTERNAL: "qPoseidon2External", Q_POSEIDON_2_INTERNAL: "qPoseidon2Internal",
  SIGMA_1: "s1", SIGMA_2: "s2", SIGMA_3: "s3", SIGMA_4: "s4", TABLE_1: "t1", TABLE_2: "t2", TABLE_3: "t3", TABLE_4: "t4",
  ID_1: "id1", ID_2: "id2", ID_3: "id3", ID_4: "id4", LAGRANGE_FIRST: "lagrangeFirst", LAGRANGE_LAST: "lagrangeLast",
};

function build(template, templatePlain, plain) {
  if (constant(template, "LOG_N") !== constant(plain, "LOG_N")) throw new Error("the template has another circuit size");
  if (constant(template, "VK_HASH") !== constant(templatePlain, "VK_HASH")) throw new Error("template and plain verifier are not the same circuit");
  const from = points(templatePlain), to = points(plain);
  const names = Object.keys(from);
  if (names.length !== 28 || names.join() !== Object.keys(to).join()) throw new Error("unexpected verification key");
  let n = 0;
  let out = template.replace(/mstore\((\w+)_([XY])_LOC, (0x[0-9a-f]{64})\)/g, (all, loc, axis, v) => {
    const name = LOC[loc], i = axis === "X" ? 0 : 1;
    if (!name || from[name][i] !== v) throw new Error(`${loc}_${axis} is not where the template should have it`);
    n++;
    return `mstore(${loc}_${axis}_LOC, ${to[name][i]})`;
  });
  if (n !== 56) throw new Error(`${n} key values replaced, expected 56`);
  const inputs = Number(constant(plain, "NUMBER_OF_PUBLIC_INPUTS"));
  for (const [k, v] of [["VK_HASH", constant(plain, "VK_HASH")], ["NUMBER_PUBLIC_INPUTS", inputs], ["REAL_NUMBER_PUBLIC_INPUTS", inputs - 8]])
    out = out.replace(new RegExp(`(uint256 constant ${k} = )\\w+;`), `$1${v};`);
  return out;
}

const [mode, t, tp, ...rest] = process.argv.slice(2);
if (mode === "write") writeFileSync(rest[1], build(read(t), read(tp), read(rest[0])));
else if (mode === "check") {
  let bad = 0;
  for (let i = 0; i < rest.length; i += 2) {
    const ok = build(read(t), read(tp), read(rest[i + 1])) === read(rest[i]);
    console.log(rest[i], ok ? "identical" : "DIFFERENT");
    if (!ok) bad++;
  }
  process.exit(bad ? 1 : 0);
} else throw new Error("mode is check or write");
