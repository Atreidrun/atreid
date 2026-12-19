// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "./VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";
import {Errors} from "../../src/libraries/Errors.sol";

/// Retire by proof: zero debt, active or frozen, one use of the note, and nothing works afterwards.
/// The proof itself (every balance zero, owner key) is checked with a real proof in RealProofsAll.
contract RetireFlowTest is VeilBase {
    function _tier1(uint256 id) internal {
        vm.prank(address(pool));
        credit.proposeTierFromProof(id, 1, 0);
        vm.warp(block.timestamp + credit.tierDelay());
        credit.applyTier(id);
        uint64 e = epochs.current();
        vm.prank(address(pool));
        leases.recordHealth(id, e, 0);
    }

    function test_retireWithZeroDebt() public {
        uint256 id = _open();
        uint256 root = pool.root();
        uint256 leaves = pool.leafCount();
        pool.retireLease(id, root, 77, hex"01");
        assertEq(uint8(leases.status(id)), uint8(LeaseRegistry.Status.RETIRED));
        assertEq(pool.leafCount(), leaves); // no new note
        assertTrue(pool.nullifierUsed(77));
    }

    function test_retireBlockedWithDebt() public {
        uint256 id = _open();
        _tier1(id);
        ShieldedPool.LeaseArgs memory a = _args(id, 5, 6);
        pool.borrow(a, 50e6, 0, hex"01");
        uint256 root = pool.root();
        vm.expectRevert(Errors.HasDebt.selector);
        pool.retireLease(id, root, 77, hex"01");
    }

    function test_retireBlockedWhenLapsedAndTwice() public {
        uint256 id = _open();
        uint256 root = pool.root();
        pool.retireLease(id, root, 77, hex"01");
        vm.expectRevert(Errors.LeaseRetired.selector);
        pool.retireLease(id, root, 78, hex"01");

        uint256 id2 = _open2();
        _tier1(id2);
        pool.borrow(_args(id2, 5, 6), 50e6, 0, hex"01");
        vm.warp(uint256(leases.deadline(id2)) + 1);
        leases.markLapsed(id2);
        root = pool.root();
        vm.expectRevert(Errors.LeaseLapsed.selector);
        pool.retireLease(id2, root, 79, hex"01");
    }

    function test_retireNullifierOnce() public {
        uint256 id = _open();
        uint256 id2 = _open2();
        uint256 root = pool.root();
        pool.retireLease(id, root, 77, hex"01");
        vm.expectRevert(abi.encodeWithSelector(Errors.NullifierUsed.selector, bytes32(uint256(77))));
        pool.retireLease(id2, root, 77, hex"01");
    }

    function test_retiredLeaseRefusesActions() public {
        uint256 id = _open();
        uint256 root = pool.root();
        pool.retireLease(id, root, 77, hex"01");
        ShieldedPool.LeaseArgs memory a = _args(id, 5, 6);
        vm.expectRevert(Errors.LeaseRetired.selector);
        pool.borrow(a, 1, 0, hex"01");
        vm.expectRevert(Errors.LeaseRetired.selector);
        pool.withdraw(a, 0, 1, 0, hex"01");
        vm.expectRevert(Errors.LeaseRetired.selector);
        pool.setOperator(a, true, hex"01");
    }

    function test_retireRejectedProof() public {
        uint256 id = _open();
        verifier.setAccept(false);
        uint256 root = pool.root();
        bytes32 c = pool.RETIRE();
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidProof.selector, c));
        pool.retireLease(id, root, 77, hex"01");
    }

    function _open2() internal returns (uint256 id) {
        ShieldedPool.OpenArgs memory a;
        a.owner = owner;
        a.ownerKeyHash = 12;
        a.operatorKeyHash = 23;
        a.leaseKeyHash = 34;
        a.viewKeyHash = 45;
        a.commitment = 1001;
        id = pool.openLease(a, hex"01");
    }
}
