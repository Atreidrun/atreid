// Same tree as contracts/src/libraries/MerkleTree.sol and packages/veil/src/merkle.ts.
use crate::hash::h2;

pub global DEPTH: u32 = 32;

pub fn root_from_path(leaf: Field, siblings: [Field; DEPTH], indices: [bool; DEPTH]) -> Field {
    let mut cur = leaf;
    for i in 0..DEPTH {
        cur = if indices[i] { h2(siblings[i], cur) } else { h2(cur, siblings[i]) };
    }
    cur
}

pub fn zeros() -> [Field; DEPTH] {
    let mut z: [Field; DEPTH] = [0; DEPTH];
    for i in 1..DEPTH {
        z[i] = h2(z[i - 1], z[i - 1]);
    }
    z
}
