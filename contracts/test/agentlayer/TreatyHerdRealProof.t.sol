// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";

/// Real UltraHonk proofs of the `treaty` and `herd` circuits (bb.js 5.3.0, test keys only, witnesses from
/// ops/scripts/gen-proof-inputs.ts) against their HonkVerifiers. Inputs are in the order of TreatyDesk.publicInputs
/// (root, epoch, commitment) and HerdGuard.publicInputs (agent, commitment, acc, count).
contract TreatyHerdRealProofTest is Test {
    function _load(string memory c, uint256 n)
        internal
        returns (IVerifier v, bytes memory proof, bytes32[] memory pubs)
    {
        v = IVerifier(deployCode(string.concat("verifiers/", c, ".sol:HonkVerifier")));
        proof = vm.readFileBinary(string.concat("test/fixtures/proofs/", c, "/proof"));
        bytes memory raw = vm.readFileBinary(string.concat("test/fixtures/proofs/", c, "/public_inputs"));
        require(raw.length == n * 32, "public inputs");
        pubs = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            bytes32 w;
            assembly ("memory-safe") {
                w := mload(add(add(raw, 32), mul(i, 32)))
            }
            pubs[i] = w;
        }
    }

    function _rejects(IVerifier v, bytes memory pr, bytes32[] memory pi) internal view returns (bool) {
        try v.verify(pr, pi) returns (bool ok) {
            return !ok;
        } catch {
            return true;
        }
    }

    function _check(string memory c, uint256 n) internal returns (bytes32[] memory pubs) {
        IVerifier v;
        bytes memory proof;
        (v, proof, pubs) = _load(c, n);
        assertLt(address(v).code.length, 24_577, "EIP-170");
        assertTrue(v.verify(proof, pubs), "real proof");
        for (uint256 i; i < n; ++i) {
            bytes32 was = pubs[i];
            pubs[i] = bytes32(uint256(was) + 1);
            assertTrue(_rejects(v, proof, pubs), vm.toString(i));
            pubs[i] = was;
        }
        // A byte in every quarter of the proof.
        for (uint256 q; q < 4; ++q) {
            uint256 at = q * proof.length / 4 + 100;
            proof[at] = bytes1(uint8(proof[at]) ^ 1);
            assertTrue(_rejects(v, proof, pubs), "changed proof");
            proof[at] = bytes1(uint8(proof[at]) ^ 1);
        }
    }

    function test_treaty() public {
        bytes32[] memory pubs = _check("treaty", 3);
        assertEq(uint256(pubs[1]), 499_256, "epoch");
    }

    function test_herd() public {
        bytes32[] memory pubs = _check("herd", 4);
        assertEq(uint256(pubs[0]), 0xa11ce, "agent");
        assertEq(uint256(pubs[3]), 2, "count");
    }
}
