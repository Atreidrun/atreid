// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Field} from "poseidon2-evm/bn254/solidity/Field.sol";
import {LibPoseidon2} from "poseidon2-evm/bn254/solidity/LibPoseidon2.sol";

/// Poseidon2 over BN254, the same sponge as Noir std::hash::poseidon2::Poseidon2::hash.
/// Wraps zemse/poseidon2-evm v2.0.0. Must pass the cross vectors in
/// packages/shared/test-vectors/poseidon2.json (phase 3a).
library Poseidon2 {
    uint256 internal constant P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    function hash2(uint256 a, uint256 b) internal pure returns (uint256 out) {
        // LibPoseidon2 allocates scratch memory on every call and never frees it. A Merkle insert
        // makes 32 calls, so memory expansion cost grows quadratically. The result is a plain value,
        // so the free memory pointer can be restored safely.
        uint256 fmp;
        assembly ("memory-safe") {
            fmp := mload(0x40)
        }
        out = Field.Type.unwrap(LibPoseidon2.hash_2(Field.Type.wrap(a % P), Field.Type.wrap(b % P)));
        assembly ("memory-safe") {
            mstore(0x40, fmp)
        }
    }

    function hash(uint256[] memory xs) internal pure returns (uint256) {
        Field.Type[] memory f = new Field.Type[](xs.length);
        for (uint256 i; i < xs.length; ++i) {
            f[i] = Field.Type.wrap(xs[i] % P);
        }
        return Field.Type.unwrap(LibPoseidon2.hash(f, f.length, false));
    }
}
