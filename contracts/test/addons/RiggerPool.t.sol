// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";
import {VeilBase} from "../veil/VeilBase.t.sol";
import {RiggerPool} from "../../src/addons/RiggerPool.sol";
import {AnchorVault} from "../../src/AnchorVault.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";

contract RiggerPoolTest is VeilBase {
    RiggerPool rp;
    address keeper = makeAddr("keeper");
    address rig1 = makeAddr("rig1");
    address rig2 = makeAddr("rig2");
    address stranger = makeAddr("stranger");
    uint256 constant MAXB = 1_000e6;
    uint256 nextKey = 100;

    event Backed(uint256 indexed leaseId, address indexed rigger, uint256 assets, uint256 shares, uint256 units);
    event PremiumPaid(uint256 indexed leaseId, address indexed payer, uint256 assets, uint256 shares);
    event ExitRequested(uint256 indexed leaseId, address indexed rigger, uint256 units, uint64 readyAt);
    event Exited(uint256 indexed leaseId, address indexed rigger, uint256 units, uint256 shares);
    event Checkpointed(uint256 indexed leaseId, uint64 lapsedAt, uint256 maxDebt);
    event Resolved(uint256 indexed leaseId, uint64 resolvedAt);
    event LossReported(uint256 indexed leaseId, uint256 writtenOff, uint256 coveredByFund, uint64 disputeEndsAt);
    event Vetoed(uint256 indexed leaseId, address indexed by, uint32 vetoCount);
    event Settled(uint256 indexed leaseId, uint256 toVault, uint256 toFund);

    function setUp() public override {
        super.setUp();
        rp = new RiggerPool(vault, leases, config, address(fund), keeper, MAXB);
    }

    // ---------- helpers ----------

    function _openLease() internal returns (uint256 id) {
        ShieldedPool.OpenArgs memory a;
        a.owner = owner;
        a.ownerKeyHash = nextKey;
        a.operatorKeyHash = 22;
        a.leaseKeyHash = 33;
        a.viewKeyHash = 44;
        a.commitment = 1000 + nextKey;
        nextKey += 1;
        id = pool.openLease(a, hex"01");
    }

    /// An open Lease at tier 1 (500 USDG line) with a fresh health record.
    function _tiered() internal returns (uint256 id) {
        id = _openLease();
        vm.prank(address(pool));
        credit.proposeTierFromProof(id, 1, 0);
        vm.warp(vm.getBlockTimestamp() + credit.tierDelay());
        credit.applyTier(id);
        uint64 e = epochs.current();
        vm.prank(address(pool));
        leases.recordHealth(id, e, 0);
    }

    function _borrow(uint256 id, uint256 amt) internal {
        vm.prank(address(pool));
        vault.borrow(id, amt);
    }

    function _lapse(uint256 id) internal {
        vm.warp(uint256(leases.deadline(id)) + 1);
        leases.markLapsed(id);
    }

    /// Writes the Lease off as the pool and reads debt and coveredByFund from the WrittenOff event, as the
    /// keeper does.
    function _writeOff(uint256 id) internal returns (uint256 debt, uint256 covered) {
        rp.checkpoint(id); // the keeper's last checkpoint, right before the write off
        vm.recordLogs();
        vm.prank(address(pool));
        vault.writeOff(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("WrittenOff(uint256,uint256,uint256,uint256)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(vault) && logs[i].topics[0] == sig) {
                uint256 lid;
                uint256 lenderLoss;
                (lid, debt, covered, lenderLoss) = abi.decode(logs[i].data, (uint256, uint256, uint256, uint256));
                assertEq(lid, id);
                assertEq(debt, covered + lenderLoss);
                return (debt, covered);
            }
        }
        revert("no WrittenOff");
    }

    function _back(address who, uint256 id, uint256 amt) internal returns (uint256 units) {
        usdg.mint(who, amt);
        vm.startPrank(who);
        usdg.approve(address(rp), amt);
        units = rp.back(id, amt);
        vm.stopPrank();
    }

    function _premium(uint256 id, uint256 amt) internal {
        usdg.mint(owner, amt);
        vm.startPrank(owner);
        usdg.approve(address(rp), amt);
        rp.payPremium(id, amt);
        vm.stopPrank();
    }

    /// The settle split, written out independently of the contract: x = L (c - t) / c restores the price,
    /// t = c (L + F) / (c + L) also refills the Insurance Fund, lenders first.
    function _expectedSplit(uint256 lenderLoss, uint256 fundPaid, uint256 c, uint256 v)
        internal
        pure
        returns (uint256 toVault, uint256 toFund)
    {
        if (v == 0 || lenderLoss + fundPaid == 0) return (0, 0);
        uint256 full = (c * (lenderLoss + fundPaid) + c + lenderLoss - 1) / (c + lenderLoss);
        uint256 t = full < v ? full : v;
        uint256 lendersOnly = (c * lenderLoss + c + lenderLoss - 1) / (c + lenderLoss);
        if (t <= lendersOnly) return (t, 0);
        toVault = (lenderLoss * (c - t) + c - 1) / c;
        if (toVault > t) toVault = t;
        toFund = t - toVault < fundPaid ? t - toVault : fundPaid;
    }

    function _valueOf(address who) internal view returns (uint256) {
        return vault.convertToAssets(vault.balanceOf(who));
    }

    function _fundAndApprove(address who, uint256 amt) internal {
        usdg.mint(who, amt);
        vm.prank(who);
        usdg.approve(address(rp), amt);
    }

    function _requestAll(address who, uint256 id) internal {
        uint256 u = rp.unitsOf(id, who);
        vm.prank(who);
        rp.requestExit(id, u);
    }

    /// A tiered Lease with rig1 400 and rig2 300 backing, lapsed with 500 of debt, checkpointed.
    function _lapsedBacked() internal returns (uint256 id) {
        id = _tiered();
        _back(rig1, id, 400e6);
        _back(rig2, id, 300e6);
        _borrow(id, 500e6);
        _lapse(id);
        rp.checkpoint(id);
    }

    function _resolvedWithLoss(uint256 fundCash) internal returns (uint256 id, uint256 debt, uint256 covered) {
        id = _lapsedBacked();
        usdg.mint(address(fund), fundCash);
        (debt, covered) = _writeOff(id);
        rp.markResolved(id);
    }

    // ---------- constructor ----------

    function test_constructorChecks() public {
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        new RiggerPool(AnchorVault(address(0)), leases, config, address(fund), keeper, MAXB);
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        new RiggerPool(vault, LeaseRegistry(address(0)), config, address(fund), keeper, MAXB);
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        new RiggerPool(vault, leases, AtreidConfig(address(0)), address(fund), keeper, MAXB);
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        new RiggerPool(vault, leases, config, address(fund), address(0), MAXB);
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        new RiggerPool(vault, leases, config, address(fund), keeper, 0);
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        new RiggerPool(vault, leases, config, stranger, keeper, MAXB);
        AtreidConfig other = new AtreidConfig(admin);
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        new RiggerPool(vault, leases, other, address(fund), keeper, MAXB);
        vm.mockCall(address(leases), abi.encodeWithSignature("vault()"), abi.encode(stranger));
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        new RiggerPool(vault, leases, config, address(fund), keeper, MAXB);
        vm.clearMockedCalls();

        assertEq(address(rp.vault()), address(vault));
        assertEq(address(rp.leases()), address(leases));
        assertEq(address(rp.config()), address(config));
        assertEq(address(rp.usdg()), address(usdg));
        assertEq(rp.insuranceFund(), address(fund));
        assertEq(rp.reporter(), keeper);
        assertEq(rp.maxBackingPerLease(), MAXB);
        assertEq(rp.EXIT_COOLDOWN(), 7 days);
        assertEq(rp.REPORT_WINDOW(), 3 days);
        assertEq(rp.DISPUTE_WINDOW(), 2 days);
    }

    // ---------- back ----------

    function test_back() public {
        uint256 id = _openLease();
        uint256 shares = vault.previewDeposit(400e6);
        _fundAndApprove(rig1, 400e6);
        vm.expectEmit(address(rp));
        emit Backed(id, rig1, 400e6, shares, shares * 1e6);
        vm.prank(rig1);
        uint256 units = rp.back(id, 400e6);
        assertEq(units, shares * 1e6);
        assertEq(rp.poolShares(id), shares);
        assertEq(rp.totalUnits(id), units);
        assertEq(rp.unitsOf(id, rig1), units);
        assertEq(rp.riggerCount(id), 1);
        assertEq(rp.backingOf(id), 400e6);
        assertEq(rp.valueOf(id, rig1), 400e6);
        assertEq(vault.balanceOf(address(rp)), shares);
        assertEq(usdg.balanceOf(address(rp)), 0);
        assertEq(usdg.allowance(address(rp), address(vault)), 0);

        _back(rig1, id, 100e6);
        assertEq(rp.riggerCount(id), 1);
        _back(rig2, id, 100e6);
        assertEq(rp.riggerCount(id), 2);
        assertApproxEqAbs(rp.backingOf(id), 600e6, 1);
    }

    function test_backGuards() public {
        uint256 id = _openLease();
        vm.expectRevert(RiggerPool.ZeroAmount.selector);
        rp.back(id, 0);

        _fundAndApprove(rig1, 5_000e6);
        vm.startPrank(rig1);
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.LeaseNotBackable.selector, LeaseRegistry.Status.NONE));
        rp.back(999, 1e6);
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.BackingCapExceeded.selector, MAXB + 1, MAXB));
        rp.back(id, MAXB + 1);
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.VaultDepositLimit.selector, 2_500e6));
        rp.back(id, 2_500e6 + 1);
        rp.back(id, MAXB);
        vm.stopPrank();

        vm.prank(guardian);
        config.pause(2);
        vm.prank(rig1);
        vm.expectRevert(RiggerPool.DepositsPaused.selector);
        rp.back(id, 1e6);
    }

    function test_backZeroUnitsRefused() public {
        uint256 id = _openLease();
        _fundAndApprove(rig1, 1e6);
        // A vault that credits no shares (forced here with a mocked balance) must not take the USDG for nothing.
        vm.mockCall(
            address(vault), abi.encodeWithSelector(IERC20.balanceOf.selector, address(rp)), abi.encode(uint256(7))
        );
        vm.prank(rig1);
        vm.expectRevert(RiggerPool.ZeroUnits.selector);
        rp.back(id, 1e6);
    }

    function test_backFrozenRetiredLapsed() public {
        uint256 id = _tiered();
        vm.prank(guardian);
        leases.setFrozen(id, true);
        _back(rig1, id, 100e6); // FROZEN is allowed

        uint256 r = _openLease();
        vm.prank(address(pool));
        leases.retire(r);
        _fundAndApprove(rig1, 1e6);
        vm.prank(rig1);
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.LeaseNotBackable.selector, LeaseRegistry.Status.RETIRED));
        rp.back(r, 1e6);

        vm.prank(guardian);
        leases.setFrozen(id, false);
        _borrow(id, 100e6);
        _lapse(id);
        vm.prank(rig1);
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.LeaseNotBackable.selector, LeaseRegistry.Status.LAPSED));
        rp.back(id, 1e6);
    }

    // ---------- premium ----------

    function test_premiumRaisesValue() public {
        uint256 id = _openLease();
        vm.expectRevert(RiggerPool.ZeroAmount.selector);
        rp.payPremium(id, 0);
        _fundAndApprove(owner, 1e6);
        vm.prank(owner);
        vm.expectRevert(RiggerPool.NoBackers.selector);
        rp.payPremium(id, 1e6);

        _back(rig1, id, 300e6);
        _back(rig2, id, 100e6);
        uint256 v1 = rp.valueOf(id, rig1);
        uint256 v2 = rp.valueOf(id, rig2);
        uint256 shares = vault.previewDeposit(40e6);
        _fundAndApprove(owner, 40e6);
        vm.expectEmit(address(rp));
        emit PremiumPaid(id, owner, 40e6, shares);
        vm.prank(owner);
        rp.payPremium(id, 40e6);
        assertApproxEqAbs(rp.valueOf(id, rig1), v1 + 30e6, 1);
        assertApproxEqAbs(rp.valueOf(id, rig2), v2 + 10e6, 1);
        // Premium is not held to the backing cap.
        _premium(id, MAXB);
        assertGt(rp.backingOf(id), MAXB);

        vm.prank(guardian);
        config.pause(2);
        vm.prank(owner);
        vm.expectRevert(RiggerPool.DepositsPaused.selector);
        rp.payPremium(id, 1e6);
    }

    function test_riggersEarnVaultInterest() public {
        uint256 id = _openLease();
        _back(rig1, id, 500e6);
        uint256 other = _tiered();
        _borrow(other, 500e6);
        vm.warp(vm.getBlockTimestamp() + 6 hours);
        assertGt(rp.valueOf(id, rig1), 500e6);
    }

    // ---------- exit ----------

    function test_requestExitAndExit() public {
        uint256 id = _openLease();
        uint256 u1 = _back(rig1, id, 400e6);
        _back(rig2, id, 100e6);

        vm.startPrank(rig1);
        vm.expectRevert(RiggerPool.ZeroAmount.selector);
        rp.requestExit(id, 0);
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.InsufficientUnits.selector, u1, u1 + 1));
        rp.requestExit(id, u1 + 1);
        vm.expectRevert(RiggerPool.NoExitRequest.selector);
        rp.exit(id);

        uint64 ready = uint64(vm.getBlockTimestamp()) + 7 days;
        vm.expectEmit(address(rp));
        emit ExitRequested(id, rig1, u1 / 4, ready);
        rp.requestExit(id, u1 / 4);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        // A new request replaces the old one and restarts the cooldown.
        rp.requestExit(id, u1 / 2);
        (uint256 qu, uint64 qr) = rp.exitRequest(id, rig1);
        assertEq(qu, u1 / 2);
        assertEq(qr, uint64(vm.getBlockTimestamp()) + 7 days);
        vm.warp(vm.getBlockTimestamp() + 7 days - 1);
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.ExitNotReady.selector, qr));
        rp.exit(id);
        vm.warp(vm.getBlockTimestamp() + 1);
        uint256 p = rp.poolShares(id);
        uint256 t = rp.totalUnits(id);
        uint256 expect = (u1 / 2) * (p + 1) / (t + 1e6);
        vm.expectEmit(address(rp));
        emit Exited(id, rig1, u1 / 2, expect);
        uint256 got = rp.exit(id);
        vm.stopPrank();

        assertEq(got, expect);
        assertEq(vault.balanceOf(rig1), expect); // aUSDG, not USDG
        assertEq(usdg.balanceOf(rig1), 0);
        assertEq(rp.unitsOf(id, rig1), u1 - u1 / 2);
        assertEq(rp.riggerCount(id), 2);
        (qu, qr) = rp.exitRequest(id, rig1);
        assertEq(qu + qr, 0);

        _requestAll(rig1, id);
        vm.warp(vm.getBlockTimestamp() + 7 days);
        vm.prank(rig1);
        rp.exit(id);
        assertEq(rp.unitsOf(id, rig1), 0);
        assertEq(rp.riggerCount(id), 1);
        assertEq(vault.balanceOf(address(rp)), rp.poolShares(id));
    }

    function test_exitWorksWhenVaultIsIlliquid() public {
        uint256 id = _openLease();
        _back(rig1, id, 400e6);
        _requestAll(rig1, id);
        uint256 out = vault.maxWithdraw(lender);
        vm.prank(lender);
        vault.withdraw(out, lender, lender);
        uint256 b = _tiered();
        _borrow(b, vault.idle());
        assertEq(vault.idle(), 0);
        vm.warp(vm.getBlockTimestamp() + 7 days);
        vm.prank(rig1);
        uint256 got = rp.exit(id);
        assertGt(got, 0);
        assertEq(vault.balanceOf(rig1), got);
    }

    function test_exitBlockedPastDeadlineBeforeLapse() public {
        uint256 id = _tiered();
        _back(rig1, id, 100e6);
        _borrow(id, 100e6);
        _requestAll(rig1, id);
        vm.warp(vm.getBlockTimestamp() + 7 days); // the 12 hour proof deadline has long passed
        assertEq(uint8(leases.status(id)), uint8(LeaseRegistry.Status.ACTIVE));
        assertFalse(rp.exitOpen(id));
        vm.prank(rig1);
        vm.expectRevert(RiggerPool.ExitBlocked.selector);
        rp.exit(id);
    }

    function test_exitFromRetiredAndFrozen() public {
        uint256 f = _tiered();
        _back(rig1, f, 100e6);
        vm.prank(guardian);
        leases.setFrozen(f, true);
        _requestAll(rig1, f);
        uint256 r = _openLease();
        _back(rig2, r, 100e6);
        _requestAll(rig2, r);
        vm.prank(address(pool));
        leases.retire(r);
        vm.warp(vm.getBlockTimestamp() + 7 days);
        assertTrue(rp.exitOpen(f));
        assertTrue(rp.exitOpen(r));
        vm.prank(rig1);
        rp.exit(f);
        vm.prank(rig2);
        rp.exit(r);
        assertEq(rp.riggerCount(f) + rp.riggerCount(r), 0);
    }

    // ---------- lapse: checkpoint and resolve ----------

    function test_checkpointAndResolveRules() public {
        uint256 id = _tiered();
        _back(rig1, id, 400e6);
        _borrow(id, 500e6);
        vm.expectRevert(RiggerPool.LeaseNotLapsed.selector);
        rp.checkpoint(id);
        vm.expectRevert(RiggerPool.LeaseNotLapsed.selector);
        rp.markResolved(id);

        _lapse(id);
        vm.expectRevert(RiggerPool.NotCheckpointed.selector);
        rp.markResolved(id);

        uint256 d0 = vault.debtOf(id);
        vm.expectEmit(address(rp));
        emit Checkpointed(id, uint64(vm.getBlockTimestamp()), d0);
        rp.checkpoint(id);
        uint64 lapsedAt = uint64(vm.getBlockTimestamp());
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.DebtOutstanding.selector, d0));
        rp.markResolved(id);

        // Debt keeps growing: a later checkpoint raises maxDebt but keeps lapsedAt.
        vm.warp(vm.getBlockTimestamp() + 10 days);
        rp.checkpoint(id);
        RiggerPool.LossState memory l = rp.lossState(id);
        assertEq(l.lapsedAt, lapsedAt);
        assertGt(l.maxDebt, d0);
        assertEq(l.maxDebt, vault.debtOf(id));

        _writeOff(id);
        // After the write off a checkpoint does not lower maxDebt.
        uint256 m = rp.lossState(id).maxDebt;
        rp.checkpoint(id);
        assertEq(rp.lossState(id).maxDebt, m);

        vm.expectEmit(address(rp));
        emit Resolved(id, uint64(vm.getBlockTimestamp()));
        rp.markResolved(id);
        vm.expectRevert(RiggerPool.AlreadyResolved.selector);
        rp.markResolved(id);
    }

    function test_exitBlockedWhileLapsedAndUnresolved() public {
        uint256 id = _lapsedBacked();
        _requestAll(rig1, id);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        assertFalse(rp.exitOpen(id));
        vm.prank(rig1);
        vm.expectRevert(RiggerPool.ExitBlocked.selector);
        rp.exit(id);

        _writeOff(id);
        rp.markResolved(id);
        // Resolved, but still inside the report window.
        assertFalse(rp.exitOpen(id));
        vm.warp(vm.getBlockTimestamp() + 3 days);
        assertFalse(rp.exitOpen(id));
        vm.warp(vm.getBlockTimestamp() + 1);
        assertTrue(rp.exitOpen(id));
    }

    // ---------- report, veto, settle ----------

    function test_reportBounds() public {
        uint256 id = _lapsedBacked();
        vm.prank(keeper);
        vm.expectRevert(RiggerPool.NotResolved.selector);
        rp.reportLoss(id, 1, 0);

        (uint256 debt, uint256 covered) = _writeOff(id);
        rp.markResolved(id);
        uint256 maxDebt = rp.lossState(id).maxDebt;
        assertGe(maxDebt, debt);

        vm.expectRevert(RiggerPool.NotReporter.selector);
        rp.reportLoss(id, debt, covered);
        vm.prank(guardian);
        vm.expectRevert(RiggerPool.NotReporter.selector);
        rp.reportLoss(id, debt, covered);

        vm.startPrank(keeper);
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.LossAboveMaxDebt.selector, maxDebt + 1, maxDebt));
        rp.reportLoss(id, maxDebt + 1, 0);
        vm.expectRevert(RiggerPool.InvalidParams.selector);
        rp.reportLoss(id, 10, 11);
        uint64 ends = uint64(vm.getBlockTimestamp()) + 2 days;
        vm.expectEmit(address(rp));
        emit LossReported(id, debt, covered, ends);
        rp.reportLoss(id, debt, covered);
        vm.expectRevert(RiggerPool.ReportExists.selector);
        rp.reportLoss(id, debt, covered);
        vm.stopPrank();

        RiggerPool.LossState memory l = rp.lossState(id);
        assertEq(l.writtenOff, debt);
        assertEq(l.coveredByFund, covered);
        assertEq(l.disputeEndsAt, ends);
        assertFalse(l.settled);
        // A live report keeps exits shut even after the report window.
        vm.warp(vm.getBlockTimestamp() + 4 days);
        assertFalse(rp.exitOpen(id));
    }

    function test_reportWindowCloses() public {
        (uint256 id, uint256 debt,) = _resolvedWithLoss(0);
        _requestAll(rig1, id);
        vm.warp(vm.getBlockTimestamp() + 3 days + 1);
        vm.prank(keeper);
        vm.expectRevert(RiggerPool.ReportWindowClosed.selector);
        rp.reportLoss(id, debt, 0);
        vm.warp(vm.getBlockTimestamp() + 4 days);
        // No report came: riggers leave with everything.
        uint256 v = rp.valueOf(id, rig1);
        vm.prank(rig1);
        uint256 got = rp.exit(id);
        assertApproxEqAbs(vault.convertToAssets(got), v, 1);
    }

    function test_vetoAndReReport() public {
        (uint256 id, uint256 debt, uint256 covered) = _resolvedWithLoss(0);
        vm.prank(guardian);
        vm.expectRevert(RiggerPool.NoReportInDispute.selector);
        rp.veto(id);

        vm.prank(keeper);
        rp.reportLoss(id, debt, covered);
        vm.prank(stranger);
        vm.expectRevert(RiggerPool.NotGuardian.selector);
        rp.veto(id);
        vm.prank(keeper);
        vm.expectRevert(RiggerPool.NotGuardian.selector);
        rp.veto(id);

        vm.expectEmit(address(rp));
        emit Vetoed(id, guardian, 1);
        vm.prank(guardian);
        rp.veto(id);
        RiggerPool.LossState memory l = rp.lossState(id);
        assertEq(l.writtenOff + l.coveredByFund + l.disputeEndsAt, 0);
        assertEq(l.vetoCount, 1);
        vm.expectRevert(RiggerPool.NoReport.selector);
        rp.settle(id);

        // The reporter may report again inside its window; the admin can veto too.
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(keeper);
        rp.reportLoss(id, debt, covered);
        vm.prank(admin);
        rp.veto(id);
        assertEq(rp.lossState(id).vetoCount, 2);
        vm.prank(keeper);
        rp.reportLoss(id, debt, covered);

        // Once the dispute window ends, no veto.
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);
        vm.prank(guardian);
        vm.expectRevert(RiggerPool.NoReportInDispute.selector);
        rp.veto(id);
        rp.settle(id);
        vm.prank(guardian);
        vm.expectRevert(RiggerPool.NoReportInDispute.selector);
        rp.veto(id);
    }

    function test_vetoThenWindowEndsOpensExits() public {
        (uint256 id, uint256 debt,) = _resolvedWithLoss(0);
        _requestAll(rig1, id);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.prank(keeper);
        rp.reportLoss(id, debt, 0);
        vm.warp(vm.getBlockTimestamp() + 1 days + 1); // the report window is over
        vm.prank(guardian);
        rp.veto(id);
        vm.prank(keeper);
        vm.expectRevert(RiggerPool.ReportWindowClosed.selector);
        rp.reportLoss(id, debt, 0);
        vm.warp(vm.getBlockTimestamp() + 7 days);
        assertTrue(rp.exitOpen(id));
        vm.prank(rig1);
        rp.exit(id);
    }

    /// The whole loss order: owner first (already seized by reels), then riggers, then the Insurance Fund,
    /// then lenders. Settle pays lenders back first, then the Insurance Fund.
    function test_fullLapseFlowPaysVaultThenFund() public {
        uint256 id = _tiered();
        _back(rig1, id, 400e6);
        _back(rig2, id, 300e6);
        _premium(id, 20e6);
        _borrow(id, 500e6);
        _lapse(id);
        rp.checkpoint(id);
        vm.warp(vm.getBlockTimestamp() + 1 days);

        usdg.mint(address(fund), 100e6);
        uint256 lenderBefore = vault.convertToAssets(vault.balanceOf(lender));
        uint256 backingBefore = rp.backingOf(id);
        (uint256 debt, uint256 covered) = _writeOff(id);
        assertEq(covered, 100e6);
        uint256 lenderAfterLoss = vault.convertToAssets(vault.balanceOf(lender));
        assertLt(lenderAfterLoss, lenderBefore);
        rp.markResolved(id);
        vm.prank(keeper);
        rp.reportLoss(id, debt, covered);
        vm.expectRevert(
            abi.encodeWithSelector(RiggerPool.DisputeOpen.selector, uint64(vm.getBlockTimestamp()) + 2 days)
        );
        rp.settle(id);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);

        vault.accrue();
        uint256 vaultUsdg = usdg.balanceOf(address(vault));
        uint256 fundUsdg = usdg.balanceOf(address(fund));
        uint256 lenderLoss = debt - covered;
        (uint256 eVault, uint256 eFund) = _expectedSplit(lenderLoss, covered, vault.totalAssets(), rp.backingOf(id));
        assertEq(eFund, covered); // the pool is big enough to refill the Insurance Fund
        assertLt(eVault, lenderLoss); // the riggers' aUSDG already took its part of the lender loss
        vm.expectEmit(address(rp));
        emit Settled(id, eVault, eFund);
        vm.prank(stranger);
        (uint256 toVault, uint256 toFund) = rp.settle(id);
        assertEq(toVault, eVault);
        assertEq(toFund, covered);
        assertEq(usdg.balanceOf(address(fund)), fundUsdg + covered);
        assertEq(usdg.balanceOf(address(vault)), vaultUsdg - covered);
        assertEq(usdg.balanceOf(address(rp)), 0);
        assertEq(vault.balanceOf(address(rp)), rp.poolShares(id));
        // Lenders are whole, not more; riggers lost the write off once.
        assertApproxEqAbs(_valueOf(lender), lenderBefore, 5);
        assertApproxEqAbs(backingBefore - rp.backingOf(id), debt, 5);
        assertTrue(rp.lossState(id).settled);
        vm.expectRevert(RiggerPool.AlreadySettled.selector);
        rp.settle(id);

        // Settled: riggers leave with what is left, pro rata.
        assertTrue(rp.exitOpen(id));
        _requestAll(rig1, id);
        _requestAll(rig2, id);
        vm.warp(vm.getBlockTimestamp() + 7 days);
        vm.prank(rig1);
        uint256 s1 = rp.exit(id);
        vm.prank(rig2);
        uint256 s2 = rp.exit(id);
        assertApproxEqRel(s1 * 3, s2 * 4, 1e12);
        assertLe(rp.poolShares(id), 3);
    }

    function _lend(address who, uint256 amt) internal {
        usdg.mint(who, amt);
        vm.startPrank(who);
        usdg.approve(address(vault), amt);
        vault.deposit(amt, who);
        vm.stopPrank();
    }

    /// The worked example: 700 USDG of rigger backing in a 2,720 USDG vault, 500 USDG written off, 100 of it
    /// paid by the Insurance Fund. After settle every other lender is worth what it was before the write off,
    /// the Insurance Fund has its 100 back, and the riggers' backing fell by the write off, not more.
    function test_settleRiggersCarryTheLossOnce() public {
        address other = makeAddr("otherLender");
        uint256 id = _tiered();
        _back(rig1, id, 400e6);
        _back(rig2, id, 300e6);
        _lend(other, 20e6);
        assertEq(vault.totalAssets(), 2_720e6);
        _borrow(id, 500e6);
        _lapse(id);
        usdg.mint(address(fund), 100e6);

        uint256 lenderPre = _valueOf(lender);
        uint256 otherPre = _valueOf(other);
        uint256 backingPre = rp.backingOf(id);
        (uint256 debt, uint256 covered) = _writeOff(id);
        assertEq(covered, 100e6);
        assertLt(_valueOf(lender), lenderPre);
        rp.markResolved(id);
        vm.prank(keeper);
        rp.reportLoss(id, debt, covered);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);

        vault.accrue();
        uint256 c = vault.totalAssets();
        uint256 lenderLoss = debt - covered;
        (uint256 toVault, uint256 toFund) = rp.settle(id);

        assertApproxEqAbs(_valueOf(lender), lenderPre, 5, "lender not back to its value before the write off");
        assertApproxEqAbs(_valueOf(other), otherPre, 5, "other lender not back to its value");
        assertEq(toFund, covered);
        assertEq(usdg.balanceOf(address(fund)), 100e6);
        assertApproxEqAbs(backingPre - rp.backingOf(id), debt, 5, "riggers must lose the write off once");
        // The pool paid out less cash than the write off: its aUSDG had already taken its part of the loss.
        assertLt(toVault + toFund, debt);
        // Adding the full Insurance Fund payment to c L / (c + L) would take about fundPaid L / (c + L) more
        // cash (about 14.7 USDG here) and leave lenders above their value before the write off.
        uint256 simpler = lenderLoss * c / (c + lenderLoss) + covered;
        assertGt(simpler - (toVault + toFund), 14e6);
    }

    /// For any vault size, backing, debt and Insurance Fund payment: after settle no lender is worth more than
    /// before the write off and none less than right after it, riggers never lose more than the write off nor
    /// pay out more cash than it, and lenders come first. When the pool is big enough, lenders are back to
    /// their value before the write off, the Insurance Fund is refilled and riggers lose exactly the write off.
    function testFuzz_settleMakesLendersWholeOnce(uint256 extra, uint256 backAmt, uint256 debtAmt, uint256 fundCash)
        public
    {
        extra = bound(extra, 0, 2_500e6);
        backAmt = bound(backAmt, 1e6, MAXB);
        debtAmt = bound(debtAmt, 1e6, 500e6);
        fundCash = bound(fundCash, 0, 600e6);
        address other = makeAddr("otherLender");
        uint256 id = _tiered();
        _back(rig1, id, backAmt);
        if (extra != 0) _lend(other, extra);
        _borrow(id, debtAmt);
        _lapse(id);
        usdg.mint(address(fund), fundCash);

        uint256 lenderPre = _valueOf(lender);
        uint256 otherPre = _valueOf(other);
        uint256 backingPre = rp.backingOf(id);
        (uint256 debt, uint256 covered) = _writeOff(id);
        uint256 lenderLow = _valueOf(lender);
        rp.markResolved(id);
        vm.prank(keeper);
        rp.reportLoss(id, debt, covered);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);

        vault.accrue();
        uint256 c = vault.totalAssets();
        uint256 v = rp.backingOf(id);
        uint256 lenderLoss = debt - covered;
        uint256 full = (c * debt + c + lenderLoss - 1) / (c + lenderLoss);
        (uint256 toVault, uint256 toFund) = rp.settle(id);

        uint256 tol = 10;
        assertLe(_valueOf(lender), lenderPre + tol, "lender above its value before the write off");
        assertLe(_valueOf(other), otherPre + tol, "other lender above its value before the write off");
        assertGe(_valueOf(lender) + 1, lenderLow, "lender below its value after the write off");
        assertLe(backingPre - rp.backingOf(id), debt + tol, "riggers lost more than the write off");
        assertLe(toVault + toFund, debt);
        assertLe(toFund, covered);
        if (toFund != 0) assertApproxEqAbs(_valueOf(lender), lenderPre, tol, "fund paid before lenders were whole");
        if (v >= full) {
            assertApproxEqAbs(_valueOf(lender), lenderPre, tol);
            assertApproxEqAbs(_valueOf(other), otherPre, tol);
            assertApproxEqAbs(toFund, covered, 1);
            assertApproxEqAbs(backingPre - rp.backingOf(id), debt, tol);
        } else {
            // Partial cover: the whole pool goes out.
            assertLe(rp.backingOf(id), 2);
        }
        assertEq(usdg.balanceOf(address(rp)), 0);
    }

    function test_settleCoverBelowLenderLoss() public {
        uint256 id = _tiered();
        _back(rig1, id, 50e6);
        _borrow(id, 500e6);
        _lapse(id);
        (uint256 debt, uint256 covered) = _writeOff(id);
        rp.markResolved(id);
        vm.prank(keeper);
        rp.reportLoss(id, debt, covered);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);
        uint256 backing = rp.backingOf(id);
        (uint256 toVault, uint256 toFund) = rp.settle(id);
        assertEq(toVault, backing);
        assertEq(toFund, 0);
        assertLe(rp.backingOf(id), 1);
    }

    function test_settleZeroReportAndEmptyPool() public {
        (uint256 id,,) = _resolvedWithLoss(0);
        vm.prank(keeper);
        rp.reportLoss(id, 0, 0);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);
        uint256 backing = rp.backingOf(id);
        (uint256 a, uint256 b) = rp.settle(id);
        assertEq(a + b, 0);
        assertEq(rp.backingOf(id), backing);

        // A Lease nobody backs settles to nothing.
        uint256 e = _tiered();
        _borrow(e, 100e6);
        _lapse(e);
        (uint256 debt,) = _writeOff(e);
        rp.markResolved(e);
        vm.prank(keeper);
        rp.reportLoss(e, debt, 0);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);
        (a, b) = rp.settle(e);
        assertEq(a + b, 0);
    }

    function test_settleWaitsForLiquidity() public {
        (uint256 id, uint256 debt, uint256 covered) = _resolvedWithLoss(0);
        vm.prank(keeper);
        rp.reportLoss(id, debt, covered);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);
        // Drain idle USDG: the lender leaves and another Lease borrows.
        uint256 out = vault.maxWithdraw(lender);
        vm.prank(lender);
        vault.withdraw(out, lender, lender);
        uint256 b = _tiered();
        _borrow(b, 500e6);
        vault.accrue();
        uint256 liquid = vault.maxWithdraw(address(rp)); // about idle(); the vault's own limit
        assertLe(liquid, vault.idle());
        vm.expectRevert(abi.encodeWithSelector(RiggerPool.InsufficientVaultLiquidity.selector, liquid));
        rp.settle(id);
        assertFalse(rp.lossState(id).settled);

        // The borrower repays; settle can be retried.
        uint256 d = vault.debtOf(b);
        usdg.mint(address(pool), d);
        vm.prank(address(pool));
        usdg.approve(address(vault), d);
        vm.prank(address(pool));
        vault.repay(b, d);
        (uint256 toVault,) = rp.settle(id);
        assertGt(toVault, 0);
        assertTrue(rp.lossState(id).settled);
    }

    // ---------- fuzz ----------

    /// Random amounts through a full lapse: settle pays the split from the price restoring formula (lenders
    /// first, never more than the report or the pool), and the only addresses that ever receive funds are the
    /// Anchor Vault, the Insurance Fund and the riggers.
    function testFuzz_lapseFlowDestinations(
        uint256 a1,
        uint256 a2,
        uint256 prem,
        uint256 borrowAmt,
        uint256 fundCash,
        uint256 reportBps,
        uint256 fundBps
    ) public {
        a1 = bound(a1, 1, 500e6);
        a2 = bound(a2, 1, 500e6);
        prem = bound(prem, 0, 300e6);
        borrowAmt = bound(borrowAmt, 1, 500e6);
        fundCash = bound(fundCash, 0, 600e6);
        reportBps = bound(reportBps, 0, 10_000);
        fundBps = bound(fundBps, 0, 10_000);

        uint256 id = _tiered();
        _back(rig1, id, a1);
        _back(rig2, id, a2);
        if (prem != 0) _premium(id, prem);
        _requestAll(rig1, id);
        _borrow(id, borrowAmt);
        _lapse(id);
        rp.checkpoint(id);
        usdg.mint(address(fund), fundCash);

        address[4] memory watched = [keeper, guardian, admin, stranger];
        uint256[4] memory usdgBefore;
        uint256[4] memory sharesBefore;
        for (uint256 i; i < 4; ++i) {
            usdgBefore[i] = usdg.balanceOf(watched[i]);
            sharesBefore[i] = vault.balanceOf(watched[i]);
        }

        (uint256 debt,) = _writeOff(id);
        rp.markResolved(id);
        uint256 reported = debt * reportBps / 10_000;
        uint256 reportedFund = reported * fundBps / 10_000;
        vm.prank(keeper);
        rp.reportLoss(id, reported, reportedFund);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1);

        vault.accrue();
        uint256 backing = rp.backingOf(id);
        uint256 vaultUsdg = usdg.balanceOf(address(vault));
        uint256 fundUsdg = usdg.balanceOf(address(fund));
        (uint256 eVault, uint256 eFund) =
            _expectedSplit(reported - reportedFund, reportedFund, vault.totalAssets(), backing);
        vm.prank(stranger);
        (uint256 toVault, uint256 toFund) = rp.settle(id);

        assertEq(toVault, eVault);
        assertEq(toFund, eFund);
        assertLe(toVault + toFund, reported < backing ? reported : backing);
        assertLe(toFund, reportedFund);
        assertEq(usdg.balanceOf(address(fund)), fundUsdg + toFund);
        assertEq(usdg.balanceOf(address(vault)), vaultUsdg - toFund);

        _requestAll(rig2, id);
        vm.warp(vm.getBlockTimestamp() + 7 days);
        uint256 left = rp.poolShares(id);
        vm.prank(rig1);
        uint256 s1 = rp.exit(id);
        vm.prank(rig2);
        uint256 s2 = rp.exit(id);
        assertLe(s1 + s2, left);
        assertEq(vault.balanceOf(rig1), s1);
        assertEq(vault.balanceOf(rig2), s2);
        assertEq(usdg.balanceOf(rig1) + usdg.balanceOf(rig2), 0);
        assertEq(usdg.balanceOf(address(rp)), 0);
        assertEq(vault.balanceOf(address(rp)), rp.poolShares(id));
        for (uint256 i; i < 4; ++i) {
            assertEq(usdg.balanceOf(watched[i]), usdgBefore[i], "USDG to a forbidden address");
            assertEq(vault.balanceOf(watched[i]), sharesBefore[i], "aUSDG to a forbidden address");
        }
    }

    address[3] riggers;
    uint256[2] ids;

    /// Random backs, premiums, exit requests, exits and time on two Leases. After every step the aUSDG held
    /// equals the sum of the Lease pools, units add up, riggerCount matches, rigger claims never exceed a
    /// pool, and no USDG stays in the contract.
    function testFuzz_accountingSequence(uint256 seed) public {
        riggers = [rig1, rig2, stranger];
        ids = [_openLease(), _openLease()];
        for (uint256 step; step < 30; ++step) {
            seed = uint256(keccak256(abi.encode(seed, step)));
            uint256 op = seed % 5;
            address who = riggers[(seed >> 8) % 3];
            uint256 id = ids[(seed >> 16) % 2];
            uint256 x = seed >> 32;
            if (op == 0) {
                uint256 b = rp.backingOf(id); // premiums can lift a pool past the cap
                if (b + 2 > MAXB) continue;
                _back(who, id, bound(x, 1, (MAXB - b) / 2));
            } else if (op == 1) {
                if (rp.totalUnits(id) == 0) continue;
                _premium(id, bound(x, 1, 50e6));
            } else if (op == 2) {
                uint256 u = rp.unitsOf(id, who);
                if (u == 0) continue;
                vm.prank(who);
                rp.requestExit(id, bound(x, 1, u));
            } else if (op == 3) {
                (uint256 qu,) = rp.exitRequest(id, who);
                if (qu == 0) continue;
                uint256 before = vault.balanceOf(who);
                vm.prank(who);
                try rp.exit(id) returns (uint256 got) {
                    assertEq(vault.balanceOf(who), before + got);
                } catch (bytes memory err) {
                    assertEq(bytes4(err), RiggerPool.ExitNotReady.selector);
                }
            } else {
                vm.warp(vm.getBlockTimestamp() + bound(x, 1, 5 days));
            }
            _checkBooks();
        }
    }

    function _checkBooks() internal view {
        assertEq(vault.balanceOf(address(rp)), rp.poolShares(ids[0]) + rp.poolShares(ids[1]), "aUSDG books");
        assertEq(usdg.balanceOf(address(rp)), 0, "USDG left in the pool");
        for (uint256 k; k < 2; ++k) {
            uint256 id = ids[k];
            uint256 units;
            uint256 count;
            uint256 claims;
            for (uint256 i; i < 3; ++i) {
                uint256 u = rp.unitsOf(id, riggers[i]);
                units += u;
                if (u != 0) count += 1;
                claims += rp.valueOf(id, riggers[i]);
                (uint256 qu,) = rp.exitRequest(id, riggers[i]);
                assertLe(qu, u, "request above units");
            }
            assertEq(units, rp.totalUnits(id), "units");
            assertEq(count, rp.riggerCount(id), "riggerCount");
            assertLe(claims, rp.backingOf(id), "claims above pool");
        }
    }

    /// Unit pricing: a first backer who inflates the unit price with a premium loses money, and later
    /// backers lose at most a rounding amount.
    function testFuzz_unitInflation(uint256 seed, uint256 prem, uint256 victimAmt) public {
        seed = bound(seed, 1, 1e6);
        prem = bound(prem, 0, 2_000e6);
        victimAmt = bound(victimAmt, 10e6, 500e6);
        uint256 id = _openLease();
        _back(stranger, id, seed);
        if (prem != 0) {
            usdg.mint(stranger, prem);
            vm.startPrank(stranger);
            usdg.approve(address(rp), prem);
            rp.payPremium(id, prem);
            vm.stopPrank();
        }
        uint256 spent = seed + prem;
        _fundAndApprove(rig1, victimAmt);
        vm.prank(rig1);
        try rp.back(id, victimAmt) {
            uint256 v = rp.valueOf(id, rig1);
            assertGe(v + victimAmt / 10_000 + 2, victimAmt, "victim loses more than 0.01%");
            assertLe(rp.valueOf(id, stranger), spent + victimAmt / 10_000 + 2, "attack profitable");
            assertLe(rp.valueOf(id, stranger) + v, rp.backingOf(id));
        } catch (bytes memory err) {
            // Only the backing cap may refuse the deposit.
            assertEq(bytes4(err), RiggerPool.BackingCapExceeded.selector);
        }
    }
}
