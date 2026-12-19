// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "../veil/VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {CreditRegistry} from "../../src/CreditRegistry.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";

/// Shared helpers for the add-on suites: Leases for any owner, tiers up to Anchored, fresh health, debt, lapse
/// and a market calendar with open windows.
abstract contract AddonBase is VeilBase {
    uint256 internal nextOwnerKey = 5_000;

    function setUp() public virtual override {
        super.setUp();
        vm.startPrank(admin);
        credit.setTier(2, CreditRegistry.TierConfig(1_500e6, 300));
        credit.setTier(3, CreditRegistry.TierConfig(3_000e6, 200));
        credit.setMaxReachableTier(3);
        vm.stopPrank();
    }

    /// Opens a Lease owned by `who`.
    function _openFor(address who) internal returns (uint256 id) {
        ShieldedPool.OpenArgs memory a;
        a.owner = who;
        a.ownerKeyHash = nextOwnerKey;
        a.operatorKeyHash = 22;
        a.leaseKeyHash = 33;
        a.viewKeyHash = 44;
        a.commitment = 10_000 + nextOwnerKey;
        nextOwnerKey += 1;
        id = pool.openLease(a, hex"01");
    }

    /// Raises a Lease one tier at a time to `t`, waiting the time in tier and the tier delay, then records a
    /// fresh health proof.
    function _tierTo(uint256 id, uint8 t) internal {
        for (uint8 cur = credit.tierOf(id); cur < t; ++cur) {
            vm.warp(vm.getBlockTimestamp() + credit.minTimeInTier(cur));
            vm.prank(address(pool));
            credit.proposeTierFromProof(id, cur + 1, 0);
            vm.warp(vm.getBlockTimestamp() + credit.tierDelay());
            credit.applyTier(id);
        }
        _fresh(id);
    }

    /// Records a health proof now.
    function _fresh(uint256 id) internal {
        uint64 e = epochs.current();
        vm.prank(address(pool));
        leases.recordHealth(id, e, 0);
    }

    /// A Lease owned by `who` at tier `t`. Opening counts as its first proof, so a Slack Lease is fresh as is.
    function _leaseAt(address who, uint8 t) internal returns (uint256 id) {
        id = _openFor(who);
        if (t > 0) _tierTo(id, t);
    }

    function _vaultBorrow(uint256 id, uint256 amt) internal {
        vm.prank(address(pool));
        vault.borrow(id, amt);
    }

    /// Lapses a Lease with vault debt (a Lease without debt has no deadline).
    function _lapse(uint256 id) internal {
        if (vault.debtOf(id) == 0) _vaultBorrow(id, 1e6);
        vm.warp(uint256(leases.deadline(id)) + 1);
        leases.markLapsed(id);
    }

    function _mintApprove(address who, address spender, uint256 amt) internal {
        usdg.mint(who, amt);
        vm.prank(who);
        usdg.approve(spender, amt);
    }

    /// Adds `n` daily 6.5 hour market windows starting tomorrow, and warps to 1 hour into the first one.
    function _openMarket(uint256 n) internal returns (uint64 firstOpen) {
        vm.startPrank(admin);
        config.grantRole(config.CALENDAR_ROLE(), admin);
        MarketCalendar.Window[] memory ws = new MarketCalendar.Window[](n);
        firstOpen = uint64(vm.getBlockTimestamp() + 1 days);
        for (uint256 i; i < n; ++i) {
            uint64 o = firstOpen + uint64(i) * 1 days;
            ws[i] = MarketCalendar.Window(o, o + 6.5 hours);
        }
        calendar.addWindows(ws);
        vm.stopPrank();
        vm.warp(firstOpen + 1 hours);
    }
}
