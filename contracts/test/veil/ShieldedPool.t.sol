// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "./VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";
import {BatchSettler} from "../../src/veil/BatchSettler.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {MockVerifier} from "../mocks/MockVerifier.sol";
import {Errors} from "../../src/libraries/Errors.sol";

contract ShieldedPoolTest is VeilBase {
    function test_openLeaseCountsPerOwner() public {
        uint256 id = _open();
        assertEq(id, 1);
        assertEq(uint8(leases.status(id)), uint8(LeaseRegistry.Status.ACTIVE));
        _open();
        _open();
        vm.expectRevert(Errors.InvalidParams.selector);
        _open();
    }

    function test_fundPullsUsdgAndInsertsNote() public {
        _open();
        uint256 before = pool.leafCount();
        _fund(300e6, 7, 2000);
        assertEq(usdg.balanceOf(address(pool)), 300e6);
        assertEq(pool.leafCount(), before + 1);
        assertTrue(pool.nullifierUsed(7));
    }

    function test_doubleSpendRejected() public {
        _open();
        _fund(1e6, 7, 2000);
        usdg.mint(owner, 1e6);
        vm.startPrank(owner);
        usdg.approve(address(pool), 1e6);
        uint256 r = pool.root();
        vm.expectRevert(abi.encodeWithSelector(Errors.NullifierUsed.selector, bytes32(uint256(7))));
        pool.fund(1e6, r, 7, 2001, "", hex"01");
        vm.stopPrank();
    }

    function test_unknownRootRejected() public {
        _open();
        vm.expectRevert(abi.encodeWithSelector(Errors.UnknownRoot.selector, bytes32(uint256(123))));
        pool.fund(1, 123, 8, 2002, "", hex"01");
    }

    function test_invalidProofRejected() public {
        _open();
        verifier.setAccept(false);
        uint256 r = pool.root();
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidProof.selector, bytes32("fund")));
        pool.fund(1, r, 8, 2002, "", hex"00");
    }

    function test_borrowNeedsTierAndLiveDebt() public {
        uint256 id = _open();
        // Build args first: _args makes external calls, and expectRevert applies to the next one.
        ShieldedPool.LeaseArgs memory a = _args(id, 9, 3000);
        vm.expectRevert(abi.encodeWithSelector(Errors.CreditLineExceeded.selector, 100e6, 0));
        pool.borrow(a, 100e6, 0, hex"01");
    }

    function test_withdrawOnlyToOwner() public {
        uint256 id = _open();
        _fund(300e6, 7, 2000);
        address someone = makeAddr("someone");
        vm.prank(someone);
        pool.withdraw(_args(id, 9, 3000), 0, 100e6, 0, hex"01");
        assertEq(usdg.balanceOf(owner), 100e6);
        assertEq(usdg.balanceOf(someone), 0);
    }

    function test_frozenLeaseCannotBorrow() public {
        uint256 id = _open();
        vm.prank(guardian);
        leases.setFrozen(id, true);
        ShieldedPool.LeaseArgs memory a = _args(id, 9, 3000);
        vm.expectRevert(Errors.LeaseFrozen.selector);
        pool.borrow(a, 1, 0, hex"01");
    }

    function test_reelNeedsLapseAndReveal() public {
        uint256 id = _open();
        ShieldedPool.ReelArgs memory a;
        a.leaseId = id;
        a.root = pool.root();
        a.priceEpoch = epochs.current();
        vm.expectRevert(Errors.LeaseNotLapsed.selector);
        pool.reelIn(a, hex"01");
    }

    function test_revealRejectsWrongKeys() public {
        uint256 id = _open();
        vm.expectRevert(Errors.LeaseNotLapsed.selector);
        leases.revealEscape(id, 1, 2);
    }

    function test_verifierReplacementPausesCircuit() public {
        MockVerifier v2 = new MockVerifier();
        vm.prank(admin);
        pool.proposeVerifier("fund", IVerifier(address(v2)));
        _open();
        uint256 r = pool.root();
        vm.expectRevert(abi.encodeWithSelector(Errors.Paused.selector, uint8(255)));
        pool.fund(1, r, 8, 2002, "", hex"01");
        vm.warp(block.timestamp + 300);
        pool.activateVerifier("fund");
        (IVerifier active,,) = pool.verifiers("fund");
        assertEq(address(active), address(v2));
    }

    function test_onlySettlerCanPullTokens() public {
        vm.expectRevert(Errors.NotSettler.selector);
        pool.releaseToSettler(address(usdg), 1);
    }

    function test_shieldedDepositAndUnshieldNeedsAssociationRoot() public {
        vm.startPrank(lender);
        usdg.approve(address(pool), 500e6);
        pool.shieldDeposit(500e6, 55, 66, "");
        vm.stopPrank();
        uint256 shares = vault.balanceOf(address(pool));
        assertGt(shares, 0);
        uint256 r = pool.root();
        vm.expectRevert(abi.encodeWithSelector(Errors.UnknownRoot.selector, bytes32(uint256(99))));
        pool.unshield(r, 1, lender, shares, 99, hex"01");
        vm.prank(guardian);
        pool.proposeAssociationRoot(99);
        vm.warp(block.timestamp + 24 hours);
        pool.unshield(r, 1, makeAddr("fresh"), shares, 99, hex"01");
        assertGt(usdg.balanceOf(makeAddr("fresh")), 0);
    }

    function test_tradeNettingAndClaim() public {
        _open();
        _fund(1_000e6, 7, 2000);
        nvda.mint(address(router), 100e18);
        usdg.mint(address(router), 100_000e6);
        router.setRate(1e12, 180); // 180e6 USDG raw -> 1e18 NVDA raw
        uint64 b = settler.currentBatch();
        ShieldedPool.TradeArgs memory t;
        t.root = pool.root();
        t.nullifier = 9;
        t.pendingCommitment = 3000;
        t.slotIn = 0;
        t.slotOut = 1;
        t.amountIn = 180e6;
        t.minOut = 0.98e18;
        t.batchId = b;
        t.priceEpoch = epochs.current();
        pool.trade(t, hex"01");

        vm.expectRevert(abi.encodeWithSelector(Errors.BatchOpen.selector, b));
        settler.settle(b);
        vm.warp(block.timestamp + 60);
        settler.settle(b);
        BatchSettler.Result memory res = settler.result(b, 1);
        assertTrue(res.settled);
        assertFalse(res.failed);
        assertEq(nvda.balanceOf(address(pool)), 1e18);
        assertEq(usdg.balanceOf(address(settler)), 0);
        pool.claimFill(pool.root(), 10, 4000, b, 0, 1, "", hex"01");
    }

    function test_batchCap() public {
        _open();
        _fund(6_000e6, 7, 2000);
        ShieldedPool.TradeArgs memory t;
        t.root = pool.root();
        t.nullifier = 9;
        t.pendingCommitment = 3000;
        t.slotOut = 1;
        t.amountIn = 5_001e6;
        t.minOut = 1;
        t.batchId = settler.currentBatch();
        t.priceEpoch = epochs.current();
        vm.expectRevert(Errors.BatchCapExceeded.selector);
        pool.trade(t, hex"01");
    }

    function test_pokeOpensEpochAtDeltaOnly() public {
        uint64 e0 = epochs.current();
        nvdaFeed.set(18054e6, block.timestamp); // +2.99%
        assertFalse(epochs.poke());
        nvdaFeed.set(18540e6, block.timestamp); // +3.00%
        assertTrue(epochs.poke());
        assertEq(epochs.current(), e0 + 1);
    }
}
