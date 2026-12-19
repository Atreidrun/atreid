// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AddonBase} from "./AddonBase.t.sol";
import {KnotDesk} from "../../src/addons/KnotDesk.sol";
import {AnchorVault} from "../../src/AnchorVault.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";

contract KnotDeskTest is AddonBase {
    KnotDesk kd;
    address lenderOwner = makeAddr("lenderOwner");
    address borrowerOwner = makeAddr("borrowerOwner");
    address stranger = makeAddr("stranger");
    uint256 lenderLease;
    uint256 borrowerLease;

    uint256 constant MAX_LINE = 2_000e6;

    function setUp() public override {
        super.setUp();
        kd = new KnotDesk(vault, leases, credit, config, 2, 2500, MAX_LINE);
        lenderLease = _leaseAt(lenderOwner, 2);
        borrowerLease = _leaseAt(borrowerOwner, 1); // 500 USDG credit line
    }

    function _post(uint256 amt, uint16 rate, uint64 maxTerm, uint8 minTier, uint16 coll) internal returns (uint256 id) {
        _mintApprove(lenderOwner, address(kd), amt);
        vm.prank(lenderOwner);
        id = kd.postLine(lenderLease, amt, rate, maxTerm, minTier, coll);
    }

    function _borrowKnot(uint256 lineId, uint256 amt, uint64 term) internal returns (uint256 id) {
        _mintApprove(borrowerOwner, address(kd), amt); // enough for any collateral up to 100%
        vm.prank(borrowerOwner);
        id = kd.borrow(lineId, borrowerLease, amt, term);
    }

    function test_constructorRejectsBadParams() public {
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        new KnotDesk(AnchorVault(address(0)), leases, credit, config, 2, 2500, MAX_LINE);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        new KnotDesk(vault, leases, credit, AtreidConfig(makeAddr("x")), 2, 2500, MAX_LINE);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        new KnotDesk(vault, leases, credit, config, 4, 2500, MAX_LINE);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        new KnotDesk(vault, leases, credit, config, 2, 999, MAX_LINE);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        new KnotDesk(vault, leases, credit, config, 2, 2500, 0);
    }

    function test_postLineRules() public {
        vm.expectRevert(KnotDesk.NotLeaseOwner.selector);
        vm.prank(stranger);
        kd.postLine(lenderLease, 100e6, 1000, 7 days, 1, 2500);

        // A Taut Lease is under the lender tier floor (Braced).
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.LeaseNotEligible.selector, borrowerLease));
        vm.prank(borrowerOwner);
        kd.postLine(borrowerLease, 100e6, 1000, 7 days, 1, 2500);

        vm.startPrank(lenderOwner);
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.LineTooLarge.selector, MAX_LINE + 1, MAX_LINE));
        kd.postLine(lenderLease, MAX_LINE + 1, 1000, 7 days, 1, 2500);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        kd.postLine(lenderLease, 100e6, 3001, 7 days, 1, 2500);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        kd.postLine(lenderLease, 100e6, 1000, 31 days, 1, 2500);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        kd.postLine(lenderLease, 100e6, 1000, 7 days, 1, 2499);
        vm.stopPrank();

        uint256 id = _post(1_000e6, 1200, 14 days, 1, 3000);
        KnotDesk.Line memory l = kd.line(id);
        assertEq(l.available, 1_000e6);
        assertEq(l.lender, lenderOwner);
        assertEq(usdg.balanceOf(address(kd)), 1_000e6);
    }

    function test_borrowAndRepayWithInterest() public {
        uint256 lineId = _post(1_000e6, 1000, 30 days, 1, 2500);
        uint256 bal0 = usdg.balanceOf(borrowerOwner);
        uint256 id = _borrowKnot(lineId, 400e6, 30 days);
        KnotDesk.Loan memory n = kd.loan(id);
        assertEq(n.collateral, 100e6);
        assertEq(n.borrower, borrowerOwner);
        // minted 400, paid 100 collateral, received 400
        assertEq(usdg.balanceOf(borrowerOwner) - bal0, 700e6);
        assertEq(kd.knotDebtOf(borrowerLease), 400e6);
        assertEq(kd.line(lineId).available, 600e6);
        assertEq(kd.line(lineId).lent, 400e6);
        assertEq(kd.headroom(borrowerLease), 100e6);

        vm.warp(vm.getBlockTimestamp() + 73 days); // capped at maturity: 30 days of interest
        uint256 owed = kd.owedNow(id);
        assertEq(owed, 400e6 + uint256(400e6) * 1000 * 30 days / (365 days * 10_000) + 1);
        _mintApprove(stranger, address(kd), owed);
        uint256 collBack = usdg.balanceOf(borrowerOwner);
        vm.prank(stranger);
        assertEq(kd.repay(id), owed);
        assertEq(usdg.balanceOf(borrowerOwner) - collBack, 100e6);
        assertEq(kd.line(lineId).available, 600e6 + owed);
        assertEq(kd.line(lineId).lent, 0);
        assertEq(kd.knotDebtOf(borrowerLease), 0);
        (uint32 loans, uint32 repaid,,) = kd.borrowerRecord(borrowerLease);
        assertEq(loans, 1);
        assertEq(repaid, 1);
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.WrongState.selector, KnotDesk.LoanState.REPAID));
        kd.repay(id);
    }

    function test_knotDebtCountsAgainstTheVaultCreditLine() public {
        uint256 lineId = _post(1_000e6, 1000, 30 days, 1, 2500);
        _vaultBorrow(borrowerLease, 300e6);
        _mintApprove(borrowerOwner, address(kd), 250e6);
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.OverCreditLine.selector, 550e6, 500e6));
        vm.prank(borrowerOwner);
        kd.borrow(lineId, borrowerLease, 250e6, 7 days);
        _borrowKnot(lineId, 200e6, 7 days);
        assertEq(kd.headroom(borrowerLease), 0);
    }

    function test_borrowRules() public {
        uint256 lineId = _post(1_000e6, 1000, 14 days, 2, 2500);
        // Borrower is Taut, the line asks for Braced.
        _mintApprove(borrowerOwner, address(kd), 100e6);
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.LeaseNotEligible.selector, borrowerLease));
        vm.prank(borrowerOwner);
        kd.borrow(lineId, borrowerLease, 100e6, 7 days);

        uint256 open = _post(1_000e6, 1000, 14 days, 1, 2500);
        vm.startPrank(borrowerOwner);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        kd.borrow(open, borrowerLease, 100e6, 15 days);
        vm.expectRevert(KnotDesk.InvalidParams.selector);
        kd.borrow(open, borrowerLease, 100e6, 1 days - 1);
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.NotEnoughOnLine.selector, 1_000e6));
        kd.borrow(open, borrowerLease, 1_000e6 + 1, 7 days);
        vm.stopPrank();

        vm.expectRevert(KnotDesk.NotLeaseOwner.selector);
        vm.prank(stranger);
        kd.borrow(open, borrowerLease, 100e6, 7 days);

        // The lender's own Lease cannot borrow from its line.
        vm.expectRevert(KnotDesk.SelfDealing.selector);
        vm.prank(lenderOwner);
        kd.borrow(open, lenderLease, 100e6, 7 days);

        // A second Lease of the lender's owner cannot either.
        uint256 other = _leaseAt(lenderOwner, 1);
        vm.expectRevert(KnotDesk.SelfDealing.selector);
        vm.prank(lenderOwner);
        kd.borrow(open, other, 100e6, 7 days);
    }

    function test_staleProofBlocksBorrowing() public {
        uint256 lineId = _post(1_000e6, 1000, 14 days, 1, 2500);
        uint64 last = leases.lease(borrowerLease).lastProof;
        vm.warp(uint256(last) + 1 days + 1);
        _mintApprove(borrowerOwner, address(kd), 100e6);
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.ProofTooOld.selector, last));
        vm.prank(borrowerOwner);
        kd.borrow(lineId, borrowerLease, 100e6, 7 days);
        _fresh(borrowerLease);
        _borrowKnot(lineId, 100e6, 7 days);
    }

    function test_pauseBlocksBorrowing() public {
        uint256 lineId = _post(1_000e6, 1000, 14 days, 1, 2500);
        vm.prank(guardian);
        config.pause(1);
        _mintApprove(borrowerOwner, address(kd), 100e6);
        vm.expectRevert(KnotDesk.BorrowsPaused.selector);
        vm.prank(borrowerOwner);
        kd.borrow(lineId, borrowerLease, 100e6, 7 days);
    }

    function test_defaultAfterGraceGivesCollateralToLine() public {
        uint256 lineId = _post(1_000e6, 1000, 14 days, 1, 5000);
        uint256 id = _borrowKnot(lineId, 400e6, 7 days);
        vm.warp(kd.loan(id).maturity + 1 days);
        assertFalse(kd.canDefault(id));
        vm.expectRevert(KnotDesk.NotDefaultable.selector);
        kd.markDefault(id);
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.prank(stranger);
        kd.markDefault(id);
        assertEq(kd.line(lineId).available, 600e6 + 200e6);
        assertEq(kd.line(lineId).lent, 0);
        assertEq(kd.knotDebtOf(borrowerLease), 0);
        (,, uint32 defaults,) = kd.borrowerRecord(borrowerLease);
        assertEq(defaults, 1);
        (,, uint32 lenderDefaults,) = kd.lenderRecord(lenderLease);
        assertEq(lenderDefaults, 1);
    }

    function test_lapseIsAnImmediateDefault() public {
        uint256 lineId = _post(1_000e6, 1000, 14 days, 1, 2500);
        uint256 id = _borrowKnot(lineId, 300e6, 14 days);
        assertFalse(kd.canDefault(id));
        _lapse(borrowerLease);
        assertTrue(kd.canDefault(id));
        kd.markDefault(id);
        assertEq(uint8(kd.loan(id).state), uint8(KnotDesk.LoanState.DEFAULTED));
    }

    function test_lenderWithdrawsFundsAndCloses() public {
        uint256 lineId = _post(1_000e6, 1000, 14 days, 1, 2500);
        _borrowKnot(lineId, 300e6, 7 days);
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.NotEnoughOnLine.selector, 700e6));
        vm.prank(lenderOwner);
        kd.withdrawLine(lineId, 700e6 + 1);
        vm.expectRevert(KnotDesk.NotLender.selector);
        vm.prank(stranger);
        kd.withdrawLine(lineId, 1);
        vm.prank(lenderOwner);
        kd.withdrawLine(lineId, 700e6);
        assertEq(usdg.balanceOf(lenderOwner), 700e6);

        _mintApprove(lenderOwner, address(kd), 2_000e6);
        vm.expectRevert(abi.encodeWithSelector(KnotDesk.LineTooLarge.selector, 300e6 + 1_701e6, MAX_LINE));
        vm.prank(lenderOwner);
        kd.fundLine(lineId, 1_701e6);
        vm.prank(lenderOwner);
        kd.fundLine(lineId, 200e6);

        vm.prank(lenderOwner);
        kd.closeLine(lineId);
        _mintApprove(borrowerOwner, address(kd), 100e6);
        vm.expectRevert(KnotDesk.LineIsClosed.selector);
        vm.prank(borrowerOwner);
        kd.borrow(lineId, borrowerLease, 100e6, 7 days);
        vm.expectRevert(KnotDesk.LineIsClosed.selector);
        vm.prank(lenderOwner);
        kd.fundLine(lineId, 1);
    }

    /// The desk's USDG always equals the lines' balances plus collateral held on active loans.
    function testFuzz_accounting(uint64 a, uint64 b, uint32 wait, bool repayFirst) public {
        uint256 lineId = _post(2_000e6, 2000, 30 days, 1, 2500);
        uint256 x = bound(a, 1e6, 250e6);
        uint256 y = bound(b, 1e6, 250e6);
        uint256 i1 = _borrowKnot(lineId, x, 30 days);
        uint256 i2 = _borrowKnot(lineId, y, 10 days);
        vm.warp(vm.getBlockTimestamp() + bound(wait, 0, 60 days));
        uint256 owed = kd.owedNow(i1);
        _mintApprove(borrowerOwner, address(kd), owed);
        vm.prank(borrowerOwner);
        kd.repay(i1);
        if (repayFirst || !kd.canDefault(i2)) {
            owed = kd.owedNow(i2);
            _mintApprove(borrowerOwner, address(kd), owed);
            vm.prank(borrowerOwner);
            kd.repay(i2);
        } else {
            kd.markDefault(i2);
        }
        KnotDesk.Line memory l = kd.line(lineId);
        assertEq(l.lent, 0);
        assertEq(usdg.balanceOf(address(kd)), l.available);
        assertEq(kd.knotDebtOf(borrowerLease), 0);
    }
}
