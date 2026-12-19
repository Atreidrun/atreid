// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";

/// A real storm rating: an UltraHonk proof made by bb 5.3.0 from the compiled `storm` circuit
/// (packages/circuits/storm/Prover.toml, test keys only) against its generated HonkVerifier. Inputs are in the order
/// of StormDesk.publicInputs: lease, commitment, 32 prices, epoch move, params hash, catalogue hash, level.
contract StormRealProofTest is Test {
    uint256 constant INPUTS = 38;
    IVerifier verifier;
    bytes proof;
    bytes32[] pubs;

    function setUp() public {
        verifier = IVerifier(deployCode("verifiers/storm.sol:HonkVerifier"));
        proof = vm.readFileBinary("test/fixtures/proofs/storm/proof");
        bytes memory raw = vm.readFileBinary("test/fixtures/proofs/storm/public_inputs");
        require(raw.length == INPUTS * 32, "38 public inputs");
        pubs = new bytes32[](INPUTS);
        for (uint256 i; i < INPUTS; ++i) {
            bytes32 w;
            assembly ("memory-safe") {
                w := mload(add(add(raw, 32), mul(i, 32)))
            }
            pubs[i] = w;
        }
    }

    function _rejects(bytes memory pr, bytes32[] memory pi) internal view returns (bool) {
        try verifier.verify(pr, pi) returns (bool ok) {
            return !ok;
        } catch {
            return true;
        }
    }

    function test_realProofVerifies() public view {
        assertTrue(verifier.verify(proof, pubs));
        assertEq(uint256(pubs[37]), 2, "level");
        // The catalogue of the shared test vector: week 2977, storms of 10, 30, 60 and 30 percent.
        assertEq(
            uint256(pubs[36]),
            12431557945669394239560024899165954933039018416259845801148306910970154999323,
            "catalogue"
        );
    }

    function test_everyChangedInputIsRejected() public view {
        for (uint256 i; i < INPUTS; ++i) {
            bytes32[] memory pi = new bytes32[](INPUTS);
            for (uint256 j; j < INPUTS; ++j) {
                pi[j] = pubs[j];
            }
            pi[i] = bytes32(uint256(pi[i]) + 1);
            assertTrue(_rejects(proof, pi), vm.toString(i));
        }
    }

    function test_changedProofIsRejected() public view {
        bytes memory bad = proof;
        bad[100] = bytes1(uint8(bad[100]) ^ 1);
        assertTrue(_rejects(bad, pubs));
    }
}
