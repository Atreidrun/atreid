// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Poseidon2} from "../../src/libraries/Poseidon2.sol";
import {MerkleTree} from "../../src/libraries/MerkleTree.sol";
import {IPoseidon2} from "poseidon2-evm/IPoseidon2.sol";
import {SLOTS, EMPTY_SLOT} from "../../src/libraries/Slots.sol";

/// Phase 3a: Solidity Poseidon2 and MerkleTree against packages/shared/test-vectors/poseidon2.json.
contract Poseidon2VectorsTest is Test {
    using MerkleTree for MerkleTree.Tree;

    MerkleTree.Tree tree;
    IPoseidon2 h;
    string json;

    function setUp() public {
        json = vm.readFile("../packages/shared/test-vectors/poseidon2.json");
        h = IPoseidon2(
            deployCode(
                "Poseidon2Split.sol:Poseidon2Hasher", abi.encode(deployCode("Poseidon2Split.sol:Poseidon2FirstHalf"))
            )
        );
        tree.init(h);
    }

    function test_hashVectors() public view {
        for (uint256 i; vm.keyExistsJson(json, string.concat(".hash[", vm.toString(i), "]")); ++i) {
            string memory p = string.concat(".hash[", vm.toString(i), "]");
            string[] memory raw = vm.parseJsonStringArray(json, string.concat(p, ".inputs"));
            uint256[] memory xs = new uint256[](raw.length);
            for (uint256 j; j < raw.length; ++j) {
                xs[j] = vm.parseUint(raw[j]);
            }
            assertEq(Poseidon2.hash(xs), vm.parseUint(vm.parseJsonString(json, string.concat(p, ".out"))), p);
        }
        assertEq(Poseidon2.hash2(1, 2), vm.parseUint(vm.parseJsonString(json, ".hash2.out")));
        // The deployed Yul hasher used by the Merkle tree gives the same output as the reference sponge.
        assertEq(h.hash_2(1, 2), Poseidon2.hash2(1, 2));
        assertEq(h.hash_1(7), _h1(7));
        assertEq(h.hash_3(1, 2, 3), _h3(1, 2, 3));
    }

    function test_merkleRoots() public {
        string[] memory zs = vm.parseJsonStringArray(json, ".merkle.zeros");
        assertEq(tree.root(), vm.parseUint(zs[32]));
        string[] memory leaves = vm.parseJsonStringArray(json, ".merkle.leaves");
        string[] memory roots = vm.parseJsonStringArray(json, ".merkle.roots");
        for (uint256 i; i < leaves.length; ++i) {
            (, uint256 r) = tree.insert(h, vm.parseUint(leaves[i]));
            assertEq(r, vm.parseUint(roots[i]));
            assertTrue(tree.isKnownRoot(r));
        }
    }

    function test_rootHistoryDropsOldRoots() public {
        (, uint256 first) = tree.insert(h, 1);
        for (uint256 i; i < 100; ++i) {
            tree.insert(h, i + 2);
        }
        assertFalse(tree.isKnownRoot(first));
    }

    function _h1(uint256 a) internal pure returns (uint256) {
        uint256[] memory x = new uint256[](1);
        x[0] = a;
        return Poseidon2.hash(x);
    }

    function _h3(uint256 a, uint256 b, uint256 c) internal pure returns (uint256) {
        uint256[] memory x = new uint256[](3);
        (x[0], x[1], x[2]) = (a, b, c);
        return Poseidon2.hash(x);
    }

    /// RiskEngine.paramsHash is two level: Poseidon2(7 globals, then Poseidon2 of each slot's 9 fields).
    function test_paramsHashTwoLevel() public view {
        uint256[] memory z = new uint256[](9);
        assertEq(Poseidon2.hash(z), EMPTY_SLOT);
        assertEq(EMPTY_SLOT, vm.parseUint(vm.parseJsonString(json, ".params.emptySlot")));
        string[] memory fs = vm.parseJsonStringArray(json, ".params.fields");
        assertEq(fs.length, 7 + SLOTS * 9);
        uint256[] memory top = new uint256[](7 + SLOTS);
        for (uint256 i; i < 7; ++i) {
            top[i] = vm.parseUint(fs[i]);
        }
        for (uint256 s; s < SLOTS; ++s) {
            uint256[] memory x = new uint256[](9);
            for (uint256 k; k < 9; ++k) {
                x[k] = vm.parseUint(fs[7 + s * 9 + k]);
            }
            top[7 + s] = Poseidon2.hash(x);
        }
        assertEq(Poseidon2.hash(top), vm.parseUint(vm.parseJsonString(json, ".params.hash")));
    }
}
