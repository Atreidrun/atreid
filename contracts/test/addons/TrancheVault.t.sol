// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../unit/Base.t.sol";
import {TrancheVault} from "../../src/addons/TrancheVault.sol";
import {AnchorVault} from "../../src/AnchorVault.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";

/// Stands in for the Anchor Vault where the real one cannot be pushed into an edge. One share is one USDG
/// unit. A deposit credits creditBps of what it takes; a withdrawal lowers the value held by the amount paid
/// plus extraDrop (negative: the value held rises).
contract ScriptedVault {
    AtreidConfig public config;
    address public asset;
    uint256 public held;
    uint256 public creditBps = 10_000;
    int256 public extraDrop;

    constructor(AtreidConfig c, address a) {
        config = c;
        asset = a;
    }

    function set(uint256 credit, int256 extra) external {
        creditBps = credit;
        extraDrop = extra;
    }

    function accrue() external {}

    function balanceOf(address) external view returns (uint256) {
        return held;
    }

    function convertToAssets(uint256 s) external pure returns (uint256) {
        return s;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function maxWithdraw(address) external view returns (uint256) {
        return held;
    }

    function deposit(uint256 a, address) external returns (uint256) {
        IERC20(asset).transferFrom(msg.sender, address(this), a);
        held += a * creditBps / 10_000;
        return a;
    }

    function withdraw(uint256 a, address r, address) external returns (uint256) {
        IERC20(asset).transfer(r, a);
        held = uint256(int256(held) - int256(a) - extraDrop);
        return a;
    }
}

contract TrancheVaultTest is Base {
    TrancheVault tv;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    address dave = makeAddr("dave");

    uint256 constant RATE = 0.04e18;
    uint16 constant FLOOR = 2000;
    uint256 constant SCAP = 40_000e6;
    uint256 constant JCAP = 20_000e6;

    event Deposited(address indexed user, bool senior, uint256 assets, uint256 shares);
    event Withdrawn(address indexed user, bool senior, uint256 assets, uint256 shares, address receiver);
    event Synced(uint256 seniorValue, uint256 juniorValue, uint256 gain, uint256 loss);

    function setUp() public override {
        super.setUp();
        _setTier(1, 3);
        _setTier(2, 3);
        _lend(10_000e6);
        tv = new TrancheVault(vault, config, RATE, FLOOR, SCAP, JCAP);
    }

    // ---------- helpers ----------

    function _dep(address who, bool senior, uint256 amt) internal returns (uint256 shares) {
        usdg.mint(who, amt);
        vm.startPrank(who);
        usdg.approve(address(tv), amt);
        shares = tv.deposit(senior, amt);
        vm.stopPrank();
    }

    function _wd(address who, bool senior, uint256 shares) internal returns (uint256) {
        vm.prank(who);
        return tv.withdraw(senior, shares, who);
    }

    function _held() internal view returns (uint256) {
        return vault.convertToAssets(vault.balanceOf(address(tv)));
    }

    /// A gain for every vault holder: USDG sent straight to the vault raises the aUSDG price.
    function _donate(uint256 amt) internal {
        usdg.mint(address(vault), amt);
    }

    /// A lender loss: borrow and write off with an empty Insurance Fund.
    function _writeOff(uint256 amt) internal {
        vm.startPrank(pool);
        vault.borrow(1, amt);
        vault.writeOff(1);
        vm.stopPrank();
    }

    function _coupon(uint256 s, uint256 dt) internal pure returns (uint256) {
        return s * RATE * dt / (365 days * 1e18);
    }

    function _fundAndApprove(address who, uint256 amt) internal {
        usdg.mint(who, amt);
        vm.prank(who);
        usdg.approve(address(tv), amt);
    }

    // ---------- constructor ----------

    function test_constructorChecks() public {
        vm.expectRevert(TrancheVault.InvalidParams.selector);
        new TrancheVault(vault, config, 0.2e18 + 1, FLOOR, 1, 1);
        vm.expectRevert(TrancheVault.InvalidParams.selector);
        new TrancheVault(vault, config, RATE, 0, 1, 1);
        vm.expectRevert(TrancheVault.InvalidParams.selector);
        new TrancheVault(vault, config, RATE, 9001, 1, 1);
        vm.expectRevert(TrancheVault.InvalidParams.selector);
        new TrancheVault(AnchorVault(address(0)), config, RATE, FLOOR, 1, 1);
        vm.expectRevert(TrancheVault.InvalidParams.selector);
        new TrancheVault(vault, AtreidConfig(address(0)), RATE, FLOOR, 1, 1);
        AtreidConfig other = new AtreidConfig(admin);
        vm.expectRevert(TrancheVault.InvalidParams.selector);
        new TrancheVault(vault, other, RATE, FLOOR, 1, 1);

        TrancheVault t = new TrancheVault(vault, config, 0.2e18, 9000, 7, 8);
        assertEq(address(t.vault()), address(vault));
        assertEq(address(t.config()), address(config));
        assertEq(address(t.usdg()), address(usdg));
        assertEq(t.seniorRateWad(), 0.2e18);
        assertEq(t.minJuniorBps(), 9000);
        assertEq(t.seniorCap(), 7);
        assertEq(t.juniorCap(), 8);
        assertEq(t.lastSync(), vm.getBlockTimestamp());
        assertEq(t.MAX_SENIOR_RATE_WAD(), 0.2e18);
        assertEq(t.MAX_MIN_JUNIOR_BPS(), 9000);
    }

    function test_emptyViews() public view {
        assertEq(tv.classValue(true), 0);
        assertEq(tv.classValue(false), 0);
        assertEq(tv.sharePriceWad(true), 1e18);
        assertEq(tv.sharePriceWad(false), 1e18);
        assertEq(tv.juniorRatioBps(), 0);
        (uint256 s, uint256 j, uint256 ss, uint256 js, uint256 t) = tv.totals();
        assertEq(s + j + ss + js + t, 0);
    }

    // ---------- deposit ----------

    function test_juniorDeposit() public {
        _fundAndApprove(alice, 1_000e6);
        vm.expectEmit(address(tv));
        emit Deposited(alice, false, 1_000e6, 1_000e6 * 1e6);
        vm.prank(alice);
        uint256 shares = tv.deposit(false, 1_000e6);

        assertEq(shares, 1_000e6 * 1e6);
        assertEq(tv.sharesOf(false, alice), shares);
        assertEq(tv.totalShares(false), shares);
        assertEq(tv.totalShares(true), 0);
        assertEq(tv.juniorValue(), 1_000e6);
        assertEq(tv.seniorValue(), 0);
        assertEq(tv.lastTotal(), 1_000e6);
        assertEq(_held(), 1_000e6);
        assertEq(tv.balanceOf(false, alice), 1_000e6);
        assertEq(tv.sharePriceWad(false), 1e18);
        assertEq(tv.juniorRatioBps(), 10_000);
        assertEq(usdg.balanceOf(address(tv)), 0);
        assertEq(usdg.allowance(address(tv), address(vault)), 0);
    }

    function test_seniorNeedsJuniorFloor() public {
        _fundAndApprove(bob, 100e6);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.JuniorBelowFloor.selector, 0, 100e6, FLOOR));
        tv.deposit(true, 100e6);

        _dep(alice, false, 1_000e6);
        _dep(bob, true, 4_000e6); // exactly 20% junior
        assertEq(tv.juniorRatioBps(), 2000);
        _fundAndApprove(bob, 1e6);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.JuniorBelowFloor.selector, 1_000e6, 4_001e6, FLOOR));
        tv.deposit(true, 1e6);
    }

    function test_caps() public {
        _fundAndApprove(alice, JCAP + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.CapExceeded.selector, false, JCAP + 1, JCAP));
        tv.deposit(false, JCAP + 1);

        _dep(alice, false, JCAP);
        _fundAndApprove(bob, SCAP + 1e6);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.CapExceeded.selector, true, SCAP + 1e6, SCAP));
        tv.deposit(true, SCAP + 1e6);
        _dep(bob, true, SCAP);
        assertEq(tv.seniorValue(), SCAP);
    }

    function test_depositGuards() public {
        vm.expectRevert(TrancheVault.ZeroAmount.selector);
        tv.deposit(false, 0);

        _fundAndApprove(alice, 100_000e6 + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.VaultDepositLimit.selector, 100_000e6));
        tv.deposit(false, 100_000e6 + 1);

        vm.prank(guardian);
        config.pause(2);
        vm.prank(alice);
        vm.expectRevert(TrancheVault.DepositsPaused.selector);
        tv.deposit(false, 1e6);
    }

    function _scripted() internal returns (ScriptedVault sv, TrancheVault t) {
        sv = new ScriptedVault(config, address(usdg));
        t = new TrancheVault(AnchorVault(address(sv)), config, RATE, FLOOR, SCAP, JCAP);
    }

    function _depTo(TrancheVault t, address who, bool senior, uint256 amt) internal returns (uint256 shares) {
        usdg.mint(who, amt);
        vm.startPrank(who);
        usdg.approve(address(t), amt);
        shares = t.deposit(senior, amt);
        vm.stopPrank();
    }

    function test_nothingCreditedReverts() public {
        (ScriptedVault sv, TrancheVault t) = _scripted();
        sv.set(0, 0);
        usdg.mint(alice, 1e6);
        vm.startPrank(alice);
        usdg.approve(address(t), 1e6);
        vm.expectRevert(TrancheVault.NothingCredited.selector);
        t.deposit(false, 1e6);
        vm.stopPrank();
    }

    /// The vault burned more value than the class had: the class pays its value and the rest is booked as a
    /// loss through the usual order, so the books still match what is held.
    function test_withdrawDropAboveClassValueBookedAsLoss() public {
        (ScriptedVault sv, TrancheVault t) = _scripted();
        _depTo(t, alice, false, 1_000e6);
        uint256 ss = _depTo(t, bob, true, 2_000e6);
        sv.set(10_000, 3);
        vm.expectEmit(address(t));
        emit Synced(0, 1_000e6 - 3, 0, 3);
        vm.prank(bob);
        assertEq(t.withdraw(true, ss, bob), 2_000e6);
        assertEq(t.seniorValue(), 0);
        assertEq(t.juniorValue(), 1_000e6 - 3);
        assertEq(t.lastTotal(), sv.held());
        assertEq(t.seniorValue() + t.juniorValue(), t.lastTotal());
    }

    /// The value held rose during a withdrawal: the class pays nothing extra and the rise is booked as a gain.
    function test_withdrawValueRiseBookedAsGain() public {
        (ScriptedVault sv, TrancheVault t) = _scripted();
        _depTo(t, alice, false, 1_000e6);
        sv.set(10_000, -10);
        vm.prank(alice);
        assertEq(t.withdraw(false, 1e6, alice), 1);
        assertEq(t.juniorValue(), 1_000e6 + 9);
        assertEq(t.lastTotal(), sv.held());
    }

    /// A first depositor who inflates the junior share price with an aUSDG donation loses money, and later
    /// depositors either lose a tiny rounding amount or are refused with ZeroShares.
    function test_inflationAttackFails() public {
        address attacker = carol;
        _dep(attacker, false, 1);
        assertEq(tv.sharesOf(false, attacker), 1e6);
        // The attacker donates 5,000 USDG of aUSDG straight to the contract.
        uint256 give = vault.convertToShares(5_000e6);
        vm.prank(lender);
        vault.transfer(address(tv), give);
        uint256 spent = 1 + vault.convertToAssets(give);

        // A dust deposit is refused instead of minting zero shares.
        _fundAndApprove(alice, 1_000);
        vm.prank(alice);
        vm.expectRevert(TrancheVault.ZeroShares.selector);
        tv.deposit(false, 1_000);

        _dep(alice, false, 1_000e6);
        uint256 victim = tv.balanceOf(false, alice);
        assertGe(victim + 1_000e6 / 10_000, 1_000e6, "victim loses more than 0.01%");
        assertLt(tv.balanceOf(false, attacker), spent, "attack profitable");
        assertLe(tv.balanceOf(false, attacker) + victim, tv.classValue(false));
    }

    // ---------- sync: gains ----------

    function test_gainPaysSeniorCouponThenJunior() public {
        _dep(alice, false, 2_000e6);
        _dep(bob, true, 8_000e6);
        vm.warp(vm.getBlockTimestamp() + 365 days);
        _donate(5_000e6);
        uint256 total = _held();
        uint256 gain = total - tv.lastTotal();
        uint256 coupon = _coupon(8_000e6, 365 days);
        assertEq(coupon, 320e6);
        assertGt(gain, coupon);

        assertEq(tv.classValue(true), 8_000e6 + coupon);
        assertEq(tv.classValue(false), 2_000e6 + gain - coupon);
        vm.expectEmit(address(tv));
        emit Synced(8_000e6 + coupon, 2_000e6 + gain - coupon, gain, 0);
        tv.sync();
        assertEq(tv.seniorValue(), 8_000e6 + coupon);
        assertEq(tv.juniorValue(), 2_000e6 + gain - coupon);
        assertEq(tv.seniorValue() + tv.juniorValue(), tv.lastTotal());
        assertEq(tv.lastTotal(), total);
        assertEq(tv.lastSync(), vm.getBlockTimestamp());
        assertGt(tv.sharePriceWad(true), 1e18);
        assertGt(tv.sharePriceWad(false), 1e18);
        assertApproxEqAbs(tv.balanceOf(true, bob), 8_320e6, 2);
    }

    function test_smallGainGoesToSeniorOnly() public {
        _dep(alice, false, 2_000e6);
        _dep(bob, true, 8_000e6);
        vm.warp(vm.getBlockTimestamp() + 365 days);
        _donate(100e6); // the tranches' part is about 50 USDG, under the 320 USDG coupon
        uint256 gain = _held() - tv.lastTotal();
        tv.sync();
        assertEq(tv.seniorValue(), 8_000e6 + gain);
        assertEq(tv.juniorValue(), 2_000e6);
    }

    function test_noTimeNoCoupon() public {
        _dep(alice, false, 2_000e6);
        _dep(bob, true, 8_000e6);
        _donate(1_000e6);
        uint256 gain = _held() - tv.lastTotal();
        tv.sync();
        assertEq(tv.seniorValue(), 8_000e6);
        assertEq(tv.juniorValue(), 2_000e6 + gain);
    }

    function test_interestFromBorrowers() public {
        _dep(alice, false, 2_000e6);
        _dep(bob, true, 8_000e6);
        vm.prank(pool);
        vault.borrow(2, 15_000e6);
        vm.warp(vm.getBlockTimestamp() + 90 days);
        tv.sync();
        uint256 gain = tv.lastTotal() - 10_000e6;
        assertGt(gain, 0);
        uint256 coupon = _coupon(8_000e6, 90 days);
        uint256 toSenior = gain < coupon ? gain : coupon;
        assertEq(tv.seniorValue(), 8_000e6 + toSenior);
        assertEq(tv.juniorValue(), 2_000e6 + gain - toSenior);
    }

    // ---------- sync: losses ----------

    function test_lossHitsJuniorFirstThenSenior() public {
        _dep(alice, false, 2_000e6);
        _dep(bob, true, 8_000e6);
        uint256 t0 = tv.lastTotal();
        _writeOff(3_000e6); // the tranches hold half the vault: about 1,500 USDG of loss
        uint256 loss = t0 - _held();
        assertGt(loss, 0);
        assertLt(loss, 2_000e6);
        vm.expectEmit(address(tv));
        emit Synced(8_000e6, 2_000e6 - loss, 0, loss);
        tv.sync();
        assertEq(tv.seniorValue(), 8_000e6);
        assertEq(tv.juniorValue(), 2_000e6 - loss);

        uint256 t1 = tv.lastTotal();
        uint256 j1 = tv.juniorValue();
        _writeOff(4_000e6);
        uint256 loss2 = t1 - _held();
        assertGt(loss2, j1);
        tv.sync();
        assertEq(tv.juniorValue(), 0);
        assertEq(tv.seniorValue(), 8_000e6 - (loss2 - j1));
        assertEq(tv.seniorValue() + tv.juniorValue(), tv.lastTotal());

        // Junior is wiped out: senior deposits are refused, a new junior deposit dilutes the old shares.
        _fundAndApprove(dave, 1e6);
        vm.prank(dave);
        vm.expectPartialRevert(TrancheVault.JuniorBelowFloor.selector);
        tv.deposit(true, 1e6);
        _dep(carol, false, 1_000e6);
        assertApproxEqAbs(tv.balanceOf(false, carol), 1_000e6, 2);
        assertLe(tv.balanceOf(false, alice), 1);
    }

    // ---------- withdraw ----------

    function test_withdrawGuards() public {
        vm.expectRevert(TrancheVault.ZeroAmount.selector);
        tv.withdraw(false, 0, alice);
        vm.expectRevert(TrancheVault.ZeroReceiver.selector);
        tv.withdraw(false, 1, address(0));
        uint256 shares = _dep(alice, false, 1_000e6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.InsufficientShares.selector, shares, shares + 1));
        tv.withdraw(false, shares + 1, alice);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.InsufficientShares.selector, 0, 1));
        tv.withdraw(true, 1, bob);
        // One share is worth a millionth of a USDG unit: nothing to pay, so refused.
        vm.prank(alice);
        vm.expectRevert(TrancheVault.ZeroAssets.selector);
        tv.withdraw(false, 1, alice);
    }

    function test_withdrawToReceiverAndWhilePaused() public {
        uint256 shares = _dep(alice, false, 1_000e6);
        vm.prank(guardian);
        config.pause(2);
        vm.expectEmit(address(tv));
        emit Withdrawn(alice, false, 400e6, shares * 2 / 5, carol);
        vm.prank(alice);
        uint256 got = tv.withdraw(false, shares * 2 / 5, carol);
        assertEq(got, 400e6);
        assertEq(usdg.balanceOf(carol), 400e6);
        assertEq(tv.juniorValue(), 600e6);
        assertEq(tv.lastTotal(), _held());
        assertEq(tv.sharesOf(false, alice), shares - shares * 2 / 5);
    }

    function test_juniorWithdrawKeepsFloor() public {
        uint256 js = _dep(alice, false, 2_000e6);
        uint256 ss = _dep(bob, true, 8_000e6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.JuniorBelowFloor.selector, 2_000e6 - 1e6, 8_000e6, FLOOR));
        tv.withdraw(false, js / 2_000, alice);

        // Senior can always leave, which lets junior leave too.
        assertEq(_wd(bob, true, ss), 8_000e6);
        assertEq(tv.seniorValue(), 0);
        assertEq(_wd(alice, false, js), 2_000e6);
        assertEq(tv.juniorValue(), 0);
        assertEq(tv.lastTotal(), _held());
        assertEq(usdg.balanceOf(alice), 2_000e6);
        assertEq(usdg.balanceOf(bob), 8_000e6);
    }

    function test_partialJuniorWithdrawAboveFloor() public {
        uint256 js = _dep(alice, false, 3_000e6);
        _dep(bob, true, 8_000e6);
        // 3,000 of 11,000 is 27%; taking 900 leaves 2,100 of 10,100, still above 20%.
        assertEq(_wd(alice, false, js * 3 / 10), 900e6);
        assertGe(tv.juniorRatioBps(), 2000);
    }

    function test_withdrawNeedsIdleLiquidity() public {
        uint256 js = _dep(alice, false, 2_000e6);
        uint256 idle = vault.idle();
        vm.prank(pool);
        vault.borrow(2, idle - 500e6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TrancheVault.InsufficientVaultLiquidity.selector, 500e6));
        tv.withdraw(false, js, alice);

        // Once the borrower repays, the same withdrawal goes through.
        uint256 d = vault.debtOf(2);
        usdg.mint(pool, d);
        vm.prank(pool);
        vault.repay(2, d);
        assertEq(_wd(alice, false, js), 2_000e6);
    }

    function test_withdrawAfterGainPaysClassValue() public {
        uint256 js = _dep(alice, false, 2_000e6);
        uint256 ss = _dep(bob, true, 8_000e6);
        vm.warp(vm.getBlockTimestamp() + 180 days);
        _donate(3_000e6);
        uint256 sv = tv.classValue(true);
        uint256 got = _wd(bob, true, ss);
        assertLe(got, sv);
        assertApproxEqAbs(got, sv, 1);
        uint256 jv = tv.classValue(false);
        uint256 gotJ = _wd(alice, false, js);
        assertLe(gotJ, jv);
        assertApproxEqAbs(gotJ, jv, 1);
        assertEq(tv.seniorValue() + tv.juniorValue(), tv.lastTotal());
    }

    // ---------- fuzz ----------

    function testFuzz_inflationAttack(uint256 seed, uint256 donation, uint256 victimAmt) public {
        uint256 seedAmt = bound(seed, 1, 1e6);
        donation = bound(donation, 0, 9_000e6);
        victimAmt = bound(victimAmt, 100e6, 10_000e6);
        _dep(carol, false, seedAmt);
        uint256 give = vault.convertToShares(donation);
        vm.prank(lender);
        vault.transfer(address(tv), give);
        uint256 spent = seedAmt + vault.convertToAssets(give);
        _dep(alice, false, victimAmt);
        uint256 victim = tv.balanceOf(false, alice);
        assertGe(victim + victimAmt / 10_000 + 1, victimAmt);
        assertLe(tv.balanceOf(false, carol), spent + victimAmt / 10_000 + 1);
        assertLe(tv.balanceOf(false, carol) + victim, tv.classValue(false));
    }

    address[4] users;
    // Path counters for test_sequenceHitsEveryPath.
    uint256[2] depOk;
    uint256[2] wdOk;
    uint256 floorRefusals;
    uint256 couponCapped;
    uint256 couponFull;
    uint256 juniorOnlyLoss;
    uint256 seniorHit;

    /// Random sequences of deposits, withdrawals, gains, losses, borrows and time. After each step: the
    /// books match the aUSDG held, gains pay senior at most the coupon and at most the gain, losses hit
    /// junior first, no class pays out more than its value, the floor holds, and user claims never exceed
    /// what is held.
    function testFuzz_sequence(uint256 seed) public {
        _runSequence(seed);
    }

    /// The fuzzed sequence is not vacuous: over a few fixed seeds it reaches every interesting path.
    function test_sequenceHitsEveryPath() public {
        for (uint256 i; i < 8; ++i) {
            _runSequence(i);
        }
        assertGt(depOk[0], 0, "junior deposits");
        assertGt(depOk[1], 0, "senior deposits");
        assertGt(wdOk[0], 0, "junior withdrawals");
        assertGt(wdOk[1], 0, "senior withdrawals");
        assertGt(floorRefusals, 0, "floor refusals");
        assertGt(couponCapped, 0, "gain below coupon");
        assertGt(couponFull, 0, "gain above coupon");
        assertGt(juniorOnlyLoss, 0, "loss absorbed by junior");
        assertGt(seniorHit, 0, "loss reaching senior");
    }

    function _runSequence(uint256 seed) internal {
        users = [alice, bob, carol, dave];
        for (uint256 step; step < 24; ++step) {
            seed = uint256(keccak256(abi.encode(seed, step)));
            _step(seed);
            _checkSync();
            _checkClaims();
        }
    }

    function _step(uint256 r) internal {
        uint256 op = r % 8;
        address u = users[(r >> 8) % 4];
        uint256 x = r >> 16;
        if (op == 0 || op == 1) {
            bool senior = op == 1;
            uint256 amt = bound(x, 1e6, 6_000e6);
            usdg.mint(u, amt);
            vm.startPrank(u);
            usdg.approve(address(tv), amt);
            try tv.deposit(senior, amt) {
                if (senior) _assertFloor();
                depOk[senior ? 1 : 0] += 1;
            } catch (bytes memory err) {
                bytes4 sel = bytes4(err);
                assertTrue(sel == TrancheVault.JuniorBelowFloor.selector || sel == TrancheVault.CapExceeded.selector);
                if (sel == TrancheVault.JuniorBelowFloor.selector) floorRefusals += 1;
            }
            vm.stopPrank();
        } else if (op == 2 || op == 3) {
            bool senior = op == 3;
            uint256 have = tv.sharesOf(senior, u);
            if (have == 0) return;
            uint256 shares = bound(x, 1, have);
            vault.accrue();
            uint256 value = tv.classValue(senior);
            vm.prank(u);
            try tv.withdraw(senior, shares, u) returns (uint256 got) {
                assertLe(got, value, "paid more than class value");
                if (!senior && tv.totalShares(true) != 0) _assertFloor();
                wdOk[senior ? 1 : 0] += 1;
            } catch (bytes memory err) {
                bytes4 sel = bytes4(err);
                assertTrue(
                    sel == TrancheVault.JuniorBelowFloor.selector
                        || sel == TrancheVault.InsufficientVaultLiquidity.selector
                        || sel == TrancheVault.ZeroAssets.selector
                );
            }
        } else if (op == 4) {
            // Time and a gain together, so a sync sees both a coupon and a gain.
            vm.warp(vm.getBlockTimestamp() + bound(x >> 64, 0, 90 days));
            _donate(bound(x, 1, 2_000e6));
        } else if (op == 5) {
            uint256 idle = vault.idle();
            if (idle < 2) return;
            _writeOff(bound(x, 1, idle / 2 < 6_000e6 ? idle / 2 : 6_000e6));
        } else if (op == 6) {
            vm.warp(vm.getBlockTimestamp() + bound(x, 1, 60 days));
        } else {
            uint256 d = vault.debtOf(2);
            if (d == 0) {
                uint256 idle = vault.idle();
                if (idle < 2) return;
                vm.prank(pool);
                vault.borrow(2, bound(x, 1, idle / 2 < 20_000e6 ? idle / 2 : 20_000e6));
            } else {
                usdg.mint(pool, d);
                vm.prank(pool);
                vault.repay(2, d);
            }
        }
    }

    function _checkSync() internal {
        // Books always match after a call.
        assertEq(tv.seniorValue() + tv.juniorValue(), tv.lastTotal(), "books");
        vault.accrue();
        uint256 s0 = tv.seniorValue();
        uint256 j0 = tv.juniorValue();
        uint256 t0 = tv.lastTotal();
        uint256 dt = vm.getBlockTimestamp() - tv.lastSync();
        uint256 total = _held();
        tv.sync();
        uint256 s1 = tv.seniorValue();
        uint256 j1 = tv.juniorValue();
        assertEq(s1 + j1, total, "sum after sync");
        assertEq(tv.lastTotal(), total);
        if (total >= t0) {
            uint256 gain = total - t0;
            assertGe(s1, s0);
            assertGe(j1, j0);
            uint256 toSenior = s1 - s0;
            assertLe(toSenior, gain, "coupon above gain");
            assertLe(toSenior, _coupon(s0, dt), "coupon above target");
            uint256 c = _coupon(s0, dt);
            assertEq(toSenior, gain < c ? gain : c);
            if (c != 0 && gain != 0) {
                if (gain < c) couponCapped += 1;
                else couponFull += 1;
            }
        } else {
            uint256 loss = t0 - total;
            assertLe(j1, j0);
            assertLe(s1, s0);
            if (s1 < s0) assertEq(j1, 0, "senior hit before junior");
            assertEq((s0 - s1) + (j0 - j1), loss);
            if (s1 < s0) seniorHit += 1;
            else if (loss > 1) juniorOnlyLoss += 1;
        }
    }

    function _checkClaims() internal view {
        uint256 sumS;
        uint256 sumJ;
        uint256 sharesS;
        uint256 sharesJ;
        for (uint256 i; i < 4; ++i) {
            sumS += tv.balanceOf(true, users[i]);
            sumJ += tv.balanceOf(false, users[i]);
            sharesS += tv.sharesOf(true, users[i]);
            sharesJ += tv.sharesOf(false, users[i]);
        }
        assertEq(sharesS, tv.totalShares(true));
        assertEq(sharesJ, tv.totalShares(false));
        assertLe(sumS, tv.classValue(true), "senior claims");
        assertLe(sumJ, tv.classValue(false), "junior claims");
        assertLe(sumS + sumJ, _held(), "claims above holdings");
    }

    function _assertFloor() internal view {
        uint256 s = tv.seniorValue();
        uint256 j = tv.juniorValue();
        assertGe(j * 10_000, uint256(FLOOR) * (s + j), "floor");
    }
}
