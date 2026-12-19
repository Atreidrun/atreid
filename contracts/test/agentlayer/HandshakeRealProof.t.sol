// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {HandshakeGate} from "../../src/agentlayer/HandshakeGate.sol";
import {HandshakeRoster} from "../../src/agentlayer/HandshakeRoster.sol";

/// A real Proof Handshake: an UltraHonk proof made by bb 5.3.0 from the compiled `handshake` circuit
/// (packages/circuits/handshake/Prover.toml, test secret only) against its generated HonkVerifier, alone and
/// through HandshakeGate with the roster calls mocked to know the proof's root.
contract HandshakeRealProofTest is Test {
    IVerifier verifier;
    HandshakeGate gate;
    address roster = address(0xA11CE);
    bytes proof;
    bytes32[] pubs;

    function setUp() public {
        verifier = IVerifier(deployCode("verifiers/handshake.sol:HonkVerifier"));
        proof = vm.readFileBinary("test/fixtures/proofs/handshake/proof");
        bytes memory raw = vm.readFileBinary("test/fixtures/proofs/handshake/public_inputs");
        require(raw.length == 7 * 32, "seven public inputs");
        pubs = new bytes32[](7);
        for (uint256 i; i < 7; ++i) {
            bytes32 w;
            assembly ("memory-safe") {
                w := mload(add(add(raw, 32), mul(i, 32)))
            }
            pubs[i] = w;
        }
        vm.etch(roster, hex"00");
        gate = new HandshakeGate(verifier, HandshakeRoster(roster));
    }

    function _p() internal view returns (HandshakeGate.Presentation memory p) {
        p.root = uint256(pubs[0]);
        p.epoch = uint64(uint256(pubs[1]));
        p.minTier = uint8(uint256(pubs[2]));
        p.freshAfter = uint64(uint256(pubs[3]));
        p.requireClean = uint256(pubs[4]) == 1;
        p.scope = uint256(pubs[5]);
        p.nullifier = uint256(pubs[6]);
    }

    function _mockRoster(uint64 nowEpoch, bool known) internal {
        vm.mockCall(roster, abi.encodeWithSelector(HandshakeRoster.epochNow.selector), abi.encode(nowEpoch));
        vm.mockCall(roster, abi.encodeWithSelector(HandshakeRoster.isKnownRoot.selector), abi.encode(known));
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
        HandshakeGate.Presentation memory p = _p();
        assertEq(p.epoch, 499257);
        assertEq(p.minTier, 1);
        assertTrue(p.requireClean);
        assertEq(p.scope, 123456789);
    }

    function test_gateBuildsTheSameInputs() public view {
        bytes32[] memory built = gate.publicInputs(_p());
        assertEq(built.length, 7);
        for (uint256 i; i < 7; ++i) {
            assertEq(built[i], pubs[i]);
        }
    }

    function test_changedTermsOrProofAreRejected() public view {
        bytes32[] memory pi = pubs;
        pi[2] = bytes32(uint256(3)); // ask for a higher tier than the agent holds
        assertTrue(_rejects(proof, pi));
        pi = pubs;
        pi[5] = bytes32(uint256(123456790)); // another service's scope
        assertTrue(_rejects(proof, pi));
        bytes memory bad = proof;
        bad[100] = bytes1(uint8(bad[100]) ^ 1);
        assertTrue(_rejects(bad, pubs));
    }

    function test_gateAcceptsFreshKnownRootsOnly() public {
        HandshakeGate.Presentation memory p = _p();
        _mockRoster(p.epoch, true);
        assertTrue(gate.verify(p, proof));
        _mockRoster(p.epoch + 1, true); // last hour's roster still counts
        assertTrue(gate.verify(p, proof));
        _mockRoster(p.epoch + 2, true); // older than that does not
        assertFalse(gate.verify(p, proof));
        _mockRoster(p.epoch, false); // a root the roster never had
        assertFalse(gate.verify(p, proof));
    }
}
