// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {MerkleTree} from "../libraries/MerkleTree.sol";
import {Poseidon2} from "../libraries/Poseidon2.sol";
import {IPoseidon2} from "poseidon2-evm/IPoseidon2.sol";

/// The note commitment tree (docs/18 section 3), split out of ShieldedPool so the pool fits EIP-170.
/// Only the pool can insert. The pool address is fixed at deploy and cannot change.
contract NoteTree {
    using MerkleTree for MerkleTree.Tree;

    address public immutable pool;
    IPoseidon2 public immutable hasher;
    MerkleTree.Tree internal _tree;

    error NotPool();

    constructor(address pool_, IPoseidon2 hasher_) {
        pool = pool_;
        hasher = hasher_;
        _tree.init(hasher_);
    }

    function insert(uint256 commitment) external returns (uint256 index, uint256 newRoot) {
        if (msg.sender != pool) revert NotPool();
        return _tree.insert(hasher, commitment);
    }

    /// Poseidon2 sponge over BN254, the same as the circuits. Lives here so the pool does not carry
    /// a second copy of the hash code.
    function hash(uint256[] calldata xs) external pure returns (uint256) {
        return Poseidon2.hash(xs);
    }

    function root() external view returns (uint256) {
        return _tree.root();
    }

    function isKnownRoot(uint256 r) external view returns (bool) {
        return _tree.isKnownRoot(r);
    }

    function leafCount() external view returns (uint256) {
        return _tree.nextIndex;
    }
}
