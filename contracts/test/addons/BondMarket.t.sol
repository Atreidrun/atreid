// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AddonBase} from "./AddonBase.t.sol";
import {BondMarket} from "../../src/addons/BondMarket.sol";
import {CreditRegistry} from "../../src/CreditRegistry.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";

contract BondMarketTest is AddonBase {
    BondMarket bm;
    address issuer = makeAddr("issuer");
    address buyer1 = makeAddr("buyer1");
    address buyer2 = makeAddr("buyer2");
    address stranger = makeAddr("stranger");
    uint256 lease;

    uint16 constant COLL = 2000; // 20%
    uint256 constant MAX_FACE = 5_000e6;

    function setUp() public override {
        super.setUp();
        bm = new BondMarket(leases, credit, config, IERC20(address(usdg)), 1, COLL, MAX_FACE);
        lease = _leaseAt(issuer, 1);
    }

    function _issue(uint256 face, uint16 rate, uint64 term) internal returns (uint256 id) {
        _mintApprove(issuer, address(bm), face);
        vm.prank(issuer);
        id = bm.issue(lease, face, rate, term);
    }

    function _buy(address who, uint256 id, uint256 amt) internal {
        _mintApprove(who, address(bm), amt);
        vm.prank(who);
        bm.buy(id, amt);
    }

    function _repay(uint256 id, uint256 amt) internal returns (uint256 paid) {
        _mintApprove(issuer, address(bm), amt);
        vm.prank(issuer);
        paid = bm.repay(id, amt);
    }

    function _claim(address who, uint256 id) internal returns (uint256 got) {
        uint256 b = usdg.balanceOf(who);
        vm.prank(who);
        bm.claim(id);
        got = usdg.balanceOf(who) - b;
    }

    // ---------- constructor ----------

    function test_constructorRejectsBadParams() public {
        IERC20 u = IERC20(address(usdg));
        vm.expectRevert(BondMarket.InvalidParams.selector);
        new BondMarket(LeaseRegistry(address(0)), credit, config, u, 1, COLL, MAX_FACE);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        new BondMarket(leases, CreditRegistry(makeAddr("x")), config, u, 1, COLL, MAX_FACE);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        new BondMarket(leases, credit, AtreidConfig(makeAddr("x")), u, 1, COLL, MAX_FACE);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        new BondMarket(leases, credit, config, u, 4, COLL, MAX_FACE);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        new BondMarket(leases, credit, config, u, 1, 499, MAX_FACE);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        new BondMarket(leases, credit, config, u, 1, 10_001, MAX_FACE);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        new BondMarket(leases, credit, config, u, 1, COLL, 0);
    }

    // ---------- issue ----------

    function test_issuePullsCollateralForFace() public {
        uint256 id = _issue(1_000e6, 1200, 30 days);
        BondMarket.Bond memory b = bm.bond(id);
        assertEq(b.collateral, 200e6);
        assertEq(usdg.balanceOf(address(bm)), 200e6);
        assertEq(usdg.balanceOf(issuer), 800e6);
        assertEq(uint8(b.state), uint8(BondMarket.State.SALE));
        assertEq(b.saleEndsAt, vm.getBlockTimestamp() + 3 days);
        (uint256 open, bool exists) = bm.openBondOf(lease);
        assertTrue(exists);
        assertEq(open, id);
        assertEq(bm.bondCount(), 1);
    }

    function test_issueRules() public {
        vm.expectRevert(BondMarket.NotIssuer.selector);
        vm.prank(stranger);
        bm.issue(lease, 1_000e6, 1000, 30 days);

        uint256 slack = _leaseAt(stranger, 0);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.LeaseNotEligible.selector, slack));
        vm.prank(stranger);
        bm.issue(slack, 1_000e6, 1000, 30 days);

        vm.startPrank(issuer);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.FaceTooLarge.selector, MAX_FACE + 1, MAX_FACE));
        bm.issue(lease, MAX_FACE + 1, 1000, 30 days);
        vm.expectRevert(BondMarket.ZeroAmount.selector);
        bm.issue(lease, 0, 1000, 30 days);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        bm.issue(lease, 1_000e6, 3001, 30 days);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        bm.issue(lease, 1_000e6, 1000, 6 days);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        bm.issue(lease, 1_000e6, 1000, 181 days);
        vm.stopPrank();

        uint256 id = _issue(1_000e6, 1000, 30 days);
        _mintApprove(issuer, address(bm), 1_000e6);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.OpenBondExists.selector, id));
        vm.prank(issuer);
        bm.issue(lease, 1_000e6, 1000, 30 days);
    }

    function test_pauseBlocksIssueAndBuy() public {
        uint256 id = _issue(1_000e6, 1000, 30 days);
        vm.prank(guardian);
        config.pause(2);
        _mintApprove(buyer1, address(bm), 100e6);
        vm.expectRevert(BondMarket.DepositsPaused.selector);
        vm.prank(buyer1);
        bm.buy(id, 100e6);
    }

    // ---------- sale ----------

    function test_buyRules() public {
        uint256 id = _issue(1_000e6, 1000, 30 days);
        _mintApprove(issuer, address(bm), 10e6);
        vm.expectRevert(BondMarket.IssuerCannotBuy.selector);
        vm.prank(issuer);
        bm.buy(id, 10e6);

        _buy(buyer1, id, 600e6);
        _mintApprove(buyer2, address(bm), 500e6);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.AboveFace.selector, 400e6));
        vm.prank(buyer2);
        bm.buy(id, 500e6);

        vm.warp(vm.getBlockTimestamp() + 3 days);
        vm.expectRevert(BondMarket.SaleClosed.selector);
        vm.prank(buyer2);
        bm.buy(id, 100e6);
        assertEq(bm.unitsOf(id, buyer1), 600e6);
    }

    function test_activateByIssuerRefundsSpareCollateral() public {
        uint256 id = _issue(1_000e6, 1200, 73 days);
        _buy(buyer1, id, 400e6);
        _buy(buyer2, id, 100e6);
        uint256 before = usdg.balanceOf(issuer);
        vm.prank(issuer);
        bm.activate(id);
        BondMarket.Bond memory b = bm.bond(id);
        assertEq(uint8(b.state), uint8(BondMarket.State.ACTIVE));
        assertEq(b.collateral, 100e6); // 20% of 500
        // 500 + 500 * 12% * 73 / 365 = 512
        assertEq(b.owed, 512e6);
        assertEq(b.maturity, vm.getBlockTimestamp() + 73 days);
        assertEq(usdg.balanceOf(issuer) - before, 500e6 + 100e6);
        assertEq(usdg.balanceOf(address(bm)), 100e6);
    }

    function test_activateRules() public {
        uint256 id = _issue(1_000e6, 1000, 30 days);
        vm.expectRevert(BondMarket.NothingSold.selector);
        vm.prank(issuer);
        bm.activate(id);
        _buy(buyer1, id, 300e6);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.SaleOpen.selector, uint64(vm.getBlockTimestamp() + 3 days)));
        vm.prank(stranger);
        bm.activate(id);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        vm.prank(stranger);
        bm.activate(id);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.WrongState.selector, BondMarket.State.ACTIVE));
        vm.prank(stranger);
        bm.activate(id);
    }

    function test_activateBlockedOnceLeaseLapsedThenAnyoneCancels() public {
        uint256 id = _issue(1_000e6, 1000, 30 days);
        _buy(buyer1, id, 300e6);
        _lapse(lease);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.LeaseNotEligible.selector, lease));
        vm.prank(issuer);
        bm.activate(id);
        vm.prank(stranger);
        bm.cancel(id);
        assertEq(usdg.balanceOf(issuer), 1_000e6); // collateral back
        vm.prank(buyer1);
        assertEq(bm.refund(id), 300e6);
        assertEq(usdg.balanceOf(address(bm)), 0);
    }

    function test_cancelRules() public {
        uint256 id = _issue(1_000e6, 1000, 30 days);
        _buy(buyer1, id, 300e6);
        vm.expectRevert(BondMarket.NotIssuer.selector);
        vm.prank(stranger);
        bm.cancel(id);
        vm.prank(issuer);
        bm.cancel(id);
        (, bool exists) = bm.openBondOf(lease);
        assertFalse(exists);
        assertEq(bm.claimable(id, buyer1), 300e6);
        vm.prank(buyer1);
        bm.refund(id);
        vm.expectRevert(BondMarket.NothingToClaim.selector);
        vm.prank(buyer1);
        bm.refund(id);

        // A sale with nothing sold can be cancelled by anyone after the window.
        uint256 id2 = _issue(500e6, 1000, 30 days);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        vm.prank(stranger);
        bm.cancel(id2);
        assertEq(usdg.balanceOf(address(bm)), 0);
    }

    // ---------- repay and claim ----------

    function test_fullRepaymentPaysHoldersExactly() public {
        uint256 id = _issue(1_000e6, 1000, 73 days);
        _buy(buyer1, id, 700e6);
        _buy(buyer2, id, 300e6);
        vm.prank(issuer);
        bm.activate(id);
        uint256 owed = bm.bond(id).owed; // 1000 + 1000 * 10% * 73/365 = 1020
        assertEq(owed, 1_020e6);
        assertEq(_repay(id, 500e6), 500e6);
        uint256 issuerBefore = usdg.balanceOf(issuer);
        // Overpaying takes only what is due.
        assertEq(_repay(id, 900e6), 520e6);
        assertEq(uint8(bm.bond(id).state), uint8(BondMarket.State.REPAID));
        // collateral (200) came back, 900 - 520 not taken
        assertEq(usdg.balanceOf(issuer) - issuerBefore, 200e6 + 380e6);
        assertEq(_claim(buyer1, id), 714e6);
        assertEq(_claim(buyer2, id), 306e6);
        assertEq(usdg.balanceOf(address(bm)), 0);
        vm.expectRevert(BondMarket.NothingToClaim.selector);
        vm.prank(buyer1);
        bm.claim(id);
    }

    function test_defaultAfterGraceSharesRepaidPlusCollateral() public {
        uint256 id = _issue(1_000e6, 1000, 73 days);
        _buy(buyer1, id, 600e6);
        _buy(buyer2, id, 400e6);
        vm.prank(issuer);
        bm.activate(id);
        _repay(id, 300e6);
        vm.warp(bm.bond(id).maturity + 2 days);
        assertFalse(bm.canDefault(id));
        vm.expectRevert(BondMarket.NotDefaultable.selector);
        bm.markDefault(id);
        vm.warp(vm.getBlockTimestamp() + 1);
        assertTrue(bm.canDefault(id));
        vm.prank(stranger);
        bm.markDefault(id);
        BondMarket.Bond memory b = bm.bond(id);
        assertEq(uint8(b.state), uint8(BondMarket.State.DEFAULTED));
        assertEq(b.pot, 500e6); // 300 repaid + 200 collateral
        assertEq(_claim(buyer1, id), 300e6);
        assertEq(_claim(buyer2, id), 200e6);
        assertEq(usdg.balanceOf(address(bm)), 0);
        (, bool exists) = bm.openBondOf(lease);
        assertFalse(exists);
    }

    function test_defaultReturnsCollateralAboveWhatIsOwed() public {
        uint256 id = _issue(1_000e6, 1000, 73 days);
        _buy(buyer1, id, 1_000e6);
        vm.prank(issuer);
        bm.activate(id);
        _repay(id, 1_000e6); // 20 short of 1,020
        vm.warp(bm.bond(id).maturity + 2 days + 1);
        uint256 before = usdg.balanceOf(issuer);
        bm.markDefault(id);
        assertEq(bm.bond(id).pot, 1_020e6);
        assertEq(usdg.balanceOf(issuer) - before, 180e6);
        assertEq(_claim(buyer1, id), 1_020e6);
        assertEq(usdg.balanceOf(address(bm)), 0);
    }

    function test_lapseIsAnImmediateDefault() public {
        uint256 id = _issue(1_000e6, 1000, 90 days);
        _buy(buyer1, id, 1_000e6);
        vm.prank(issuer);
        bm.activate(id);
        assertFalse(bm.canDefault(id));
        _lapse(lease);
        assertTrue(bm.canDefault(id));
        bm.markDefault(id);
        assertEq(_claim(buyer1, id), 200e6);
    }

    function test_repayAndDefaultNeedActive() public {
        uint256 id = _issue(1_000e6, 1000, 30 days);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.WrongState.selector, BondMarket.State.SALE));
        bm.repay(id, 1);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.WrongState.selector, BondMarket.State.SALE));
        bm.markDefault(id);
        vm.expectRevert(abi.encodeWithSelector(BondMarket.WrongState.selector, BondMarket.State.SALE));
        bm.claim(id);
        vm.expectRevert(BondMarket.InvalidParams.selector);
        bm.bond(7);
    }

    function test_newBondAfterRepayment() public {
        uint256 id = _issue(500e6, 1000, 7 days);
        _buy(buyer1, id, 500e6);
        vm.prank(issuer);
        bm.activate(id);
        _repay(id, bm.bond(id).owed);
        uint256 id2 = _issue(500e6, 800, 14 days);
        assertEq(id2, 1);
    }

    /// Whatever the buys, repayment and outcome, every unit of USDG that came in goes out to the issuer or a
    /// holder, and holders never get more than they were owed.
    function testFuzz_conservation(uint96 a1, uint96 a2, uint96 rep, uint16 rate, bool late) public {
        uint256 face = 4_000e6;
        uint256 x1 = bound(a1, 1, 2_000e6);
        uint256 x2 = bound(a2, 1, 2_000e6);
        rate = uint16(bound(rate, 0, 3000));
        uint256 id = _issue(face, rate, 30 days);
        _buy(buyer1, id, x1);
        _buy(buyer2, id, x2);
        vm.prank(issuer);
        bm.activate(id);
        uint256 owed = bm.bond(id).owed;
        uint256 r = bound(rep, 0, owed);
        if (r != 0) _repay(id, r);
        if (r < owed) {
            vm.warp(bm.bond(id).maturity + (late ? 30 days : 2 days + 1));
            bm.markDefault(id);
        }
        uint256 g1 = _claim(buyer1, id);
        uint256 g2 = _claim(buyer2, id);
        assertEq(usdg.balanceOf(address(bm)), 0);
        assertLe(g1 + g2, owed);
        // Pro rata within one base unit of rounding.
        assertApproxEqAbs(g1 * (x1 + x2), (g1 + g2) * x1, x1 + x2);
    }
}
