// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {SLOTS} from "../../src/libraries/Slots.sol";

/// Every circuit: a real UltraHonk proof made by bb from the compiled circuit (witnesses from
/// ops/scripts/gen-proof-inputs.ts, test secrets only) against its generated HonkVerifier.
/// Checks the proof passes, the public input count equals what ShieldedPool builds for that
/// circuit, and that a changed public input or a changed proof is rejected.
contract RealProofsAllTest is Test {
    struct Case {
        string name;
        uint256 publicInputs; // what ShieldedPool passes (lender_deposit is not called by the pool)
    }

    function _cases() internal pure returns (Case[13] memory c) {
        c[0] = Case("lease_open", 13);
        c[1] = Case("fund", 5);
        c[2] = Case("trade", 12 + SLOTS);
        c[3] = Case("claim", 8);
        c[4] = Case("borrow", 10 + SLOTS);
        c[5] = Case("repay", 6);
        c[6] = Case("health", 12 + SLOTS);
        c[7] = Case("withdraw", 11 + SLOTS);
        c[8] = Case("tier", 6);
        c[9] = Case("operator", 5);
        c[10] = Case("reel", 14 + SLOTS);
        c[11] = Case("lender_withdraw", 5);
        c[12] = Case("lender_deposit", 2);
    }

    function _load(string memory name) internal view returns (bytes memory proof, bytes32[] memory pubs) {
        string memory dir = string.concat("test/fixtures/proofs/", name, "/");
        proof = vm.readFileBinary(string.concat(dir, "proof"));
        bytes memory raw = vm.readFileBinary(string.concat(dir, "public_inputs"));
        require(raw.length % 32 == 0, "public inputs");
        pubs = new bytes32[](raw.length / 32);
        for (uint256 i; i < pubs.length; ++i) {
            bytes32 w;
            assembly ("memory-safe") {
                w := mload(add(add(raw, 32), mul(i, 32)))
            }
            pubs[i] = w;
        }
    }

    function _verifier(string memory name) internal returns (IVerifier) {
        return IVerifier(deployCode(string.concat("verifiers/", name, ".sol:HonkVerifier")));
    }

    function _rejects(IVerifier v, bytes memory proof, bytes32[] memory pubs) internal view returns (bool) {
        try v.verify(proof, pubs) returns (bool ok) {
            return !ok;
        } catch {
            return true;
        }
    }

    function test_everyCircuitRealProof() public {
        Case[13] memory cs = _cases();
        for (uint256 i; i < cs.length; ++i) {
            (bytes memory proof, bytes32[] memory pubs) = _load(cs[i].name);
            IVerifier v = _verifier(cs[i].name);
            assertEq(pubs.length, cs[i].publicInputs, cs[i].name);
            assertTrue(v.verify(proof, pubs), cs[i].name);

            bytes32[] memory bad = new bytes32[](pubs.length);
            for (uint256 k; k < pubs.length; ++k) {
                bad[k] = pubs[k];
            }
            bad[0] = bytes32(uint256(bad[0]) ^ 1);
            assertTrue(_rejects(v, proof, bad), string.concat(cs[i].name, ": changed input accepted"));

            bytes memory p = bytes.concat(proof);
            p[p.length / 2] = bytes1(uint8(p[p.length / 2]) ^ 1);
            assertTrue(_rejects(v, p, pubs), string.concat(cs[i].name, ": changed proof accepted"));
        }
    }

    function test_proofForOneCircuitFailsOnAnother() public {
        (bytes memory proof, bytes32[] memory pubs) = _load("repay");
        assertTrue(_rejects(_verifier("tier"), proof, pubs)); // same input count, different circuit
    }

    /// docs/18 section 3: verification gas per circuit (target at most 3,000,000). Logged.
    function test_verificationGas() public {
        Case[13] memory cs = _cases();
        for (uint256 i; i < cs.length; ++i) {
            (bytes memory proof, bytes32[] memory pubs) = _load(cs[i].name);
            IVerifier v = _verifier(cs[i].name);
            v.verify(proof, pubs); // warm the code, as in a busy block the verifier stays the same
            uint256 g = gasleft();
            assertTrue(v.verify(proof, pubs));
            emit log_named_uint(cs[i].name, g - gasleft());
        }
    }
}
