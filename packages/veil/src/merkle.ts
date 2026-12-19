// Mirrors contracts/src/libraries/MerkleTree.sol: depth 32, empty leaf 0, zeros[i+1] = H(zeros[i], zeros[i]).
import { hash2 } from "./hash.js";

export const DEPTH = 32;

let ZEROS: bigint[] | undefined;
export function zeros(): bigint[] {
  if (ZEROS) return ZEROS;
  const z = [0n];
  for (let i = 1; i <= DEPTH; i++) z.push(hash2(z[i - 1], z[i - 1]));
  return (ZEROS = z);
}

/** Sparse in-memory tree for scanners and provers. */
export class MerkleTree {
  private layers: Map<number, bigint>[] = Array.from({ length: DEPTH + 1 }, () => new Map());
  size = 0;

  insert(leaf: bigint): number {
    const index = this.size++;
    let idx = index;
    let cur = leaf;
    this.layers[0].set(idx, cur);
    for (let level = 0; level < DEPTH; level++) {
      const sib = this.node(level, idx ^ 1);
      cur = idx % 2 === 0 ? hash2(cur, sib) : hash2(sib, cur);
      idx = Math.floor(idx / 2);
      this.layers[level + 1].set(idx, cur);
    }
    return index;
  }

  node(level: number, idx: number): bigint {
    return this.layers[level].get(idx) ?? zeros()[level];
  }

  root(): bigint {
    return this.node(DEPTH, 0);
  }

  path(index: number): { siblings: bigint[]; indices: number[] } {
    const siblings: bigint[] = [];
    const indices: number[] = [];
    let idx = index;
    for (let level = 0; level < DEPTH; level++) {
      siblings.push(this.node(level, idx ^ 1));
      indices.push(idx & 1);
      idx = Math.floor(idx / 2);
    }
    return { siblings, indices };
  }
}

export function rootFromPath(leaf: bigint, siblings: bigint[], indices: number[]): bigint {
  let cur = leaf;
  for (let i = 0; i < siblings.length; i++) cur = indices[i] ? hash2(siblings[i], cur) : hash2(cur, siblings[i]);
  return cur;
}
