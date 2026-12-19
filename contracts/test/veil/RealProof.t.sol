// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "./VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {Errors} from "../../src/libraries/Errors.sol";

/// End to end: a real UltraHonk proof made by bb from the compiled lease_open circuit
/// (inputs from ops/scripts/gen-proof-inputs.ts, test secrets only) against the generated HonkVerifier,
/// directly and through ShieldedPool.openLease. Fixtures are produced by the Railway circuits job.
contract RealProofTest is VeilBase {
    string constant DIR = "test/fixtures/proofs/lease_open/";
    IVerifier real;
    bytes proof;
    bytes32[] pubs;

    function setUp() public override {
        proof = vm.readFileBinary(string.concat(DIR, "proof"));
        bytes memory raw = vm.readFileBinary(string.concat(DIR, "public_inputs"));
        require(raw.length % 32 == 0, "public inputs");
        pubs = new bytes32[](raw.length / 32);
        for (uint256 i; i < pubs.length; ++i) {
            bytes32 w;
            assembly ("memory-safe") {
                w := mload(add(add(raw, 32), mul(i, 32)))
            }
            pubs[i] = w;
        }
        super.setUp();
        real = IVerifier(deployCode("verifiers/lease_open.sol:HonkVerifier"));
    }

    function _lanternPub() internal view override returns (uint256, uint256) {
        // pi[5], pi[6] of lease_open are the Lantern key the escape was encrypted to.
        bytes memory raw = vm.readFileBinary(string.concat(DIR, "public_inputs"));
        uint256 x;
        uint256 y;
        assembly ("memory-safe") {
            x := mload(add(raw, add(32, 160)))
            y := mload(add(raw, add(32, 192)))
        }
        return (x, y);
    }

    function test_realProofVerifies() public view {
        assertEq(pubs.length, 13);
        assertTrue(real.verify(proof, pubs));
    }

    function test_tamperedInputRejected() public {
        bytes32[] memory bad = pubs;
        bad[12] = bytes32(uint256(bad[12]) ^ 1); // commitment
        bool ok;
        try real.verify(proof, bad) returns (bool r) {
            ok = r;
        } catch {}
        assertFalse(ok);
    }

    function test_tamperedProofRejected() public {
        bytes memory p = bytes.concat(proof);
        p[100] = bytes1(uint8(p[100]) ^ 1);
        bool ok;
        try real.verify(p, pubs) returns (bool r) {
            ok = r;
        } catch {}
        assertFalse(ok);
    }

    function _openArgs() internal view returns (ShieldedPool.OpenArgs memory a) {
        a.owner = owner;
        a.leaseKeyHash = uint256(pubs[1]);
        a.ownerKeyHash = uint256(pubs[2]);
        a.operatorKeyHash = uint256(pubs[3]);
        a.viewKeyHash = uint256(pubs[4]);
        for (uint256 i; i < 5; ++i) {
            a.escape[i] = uint256(pubs[7 + i]);
        }
        a.commitment = uint256(pubs[12]);
    }

    function _useRealVerifier() internal {
        bytes32 c = pool.LEASE_OPEN(); // read first: prank applies to the next external call
        vm.prank(admin);
        pool.proposeVerifier(c, real);
        vm.warp(block.timestamp + 300);
        pool.activateVerifier(c);
    }

    function test_openLeaseWithRealProof() public {
        assertEq(uint256(pubs[0]), leases.nextLeaseId(), "proof was made for the next Lease ID");
        _useRealVerifier();
        ShieldedPool.OpenArgs memory a = _openArgs();
        uint256 id = pool.openLease(a, proof);
        assertEq(id, uint256(pubs[0]));
        assertEq(pool.leafCount(), 1);
    }

    function test_openLeaseRejectsSwappedOwnerKey() public {
        _useRealVerifier();
        ShieldedPool.OpenArgs memory a = _openArgs();
        a.ownerKeyHash ^= 1;
        vm.expectRevert();
        pool.openLease(a, proof);
    }
}
