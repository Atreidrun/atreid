// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "./VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";
import {LanternRegistry} from "../../src/veil/LanternRegistry.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {Poseidon2} from "../../src/libraries/Poseidon2.sol";
import {Errors} from "../../src/libraries/Errors.sol";

/// Lease lifecycle in LeaseRegistry and LanternRegistry: open limits, health records, deadlines by
/// session, lapse, Lantern shares, reveal, freeze and retire.
contract LifecycleTest is VeilBase {
    uint256 constant SECRET = 7;
    uint256 constant VIEW = 8;
    address keeper = makeAddr("keeper");

    function _h(uint256 x) internal pure returns (uint256) {
        uint256[] memory a = new uint256[](1);
        a[0] = x;
        return Poseidon2.hash(a);
    }

    function _openReal(uint256 ownerKeyHash) internal returns (uint256 id) {
        ShieldedPool.OpenArgs memory a;
        a.owner = owner;
        a.ownerKeyHash = ownerKeyHash;
        a.operatorKeyHash = 22;
        a.leaseKeyHash = _h(SECRET);
        a.viewKeyHash = _h(VIEW);
        a.commitment = 1000 + ownerKeyHash;
        id = pool.openLease(a, hex"01");
    }

    function _tier1(uint256 id) internal {
        vm.prank(address(pool));
        credit.proposeTierFromProof(id, 1, 0);
        vm.warp(block.timestamp + credit.tierDelay());
        credit.applyTier(id);
        _refresh(id);
    }

    /// A fresh health record now, as the pool would write after a health proof.
    function _refresh(uint256 id) internal {
        uint64 e = epochs.current();
        vm.prank(address(pool));
        leases.recordHealth(id, e, 0);
    }

    function _borrow(uint256 id, uint256 amt) internal {
        vm.prank(address(pool));
        vault.borrow(id, amt);
    }

    function _lapse() internal returns (uint256 id) {
        id = _openReal(11);
        _tier1(id);
        _borrow(id, 100e6);
        vm.warp(uint256(leases.deadline(id)) + 1);
        leases.markLapsed(id);
    }

    function _window(uint64 openTs, uint64 closeTs) internal {
        bytes32 role = config.CALENDAR_ROLE();
        vm.prank(admin);
        config.grantRole(role, keeper);
        MarketCalendar.Window[] memory ws = new MarketCalendar.Window[](1);
        ws[0] = MarketCalendar.Window(openTs, closeTs);
        vm.prank(keeper);
        calendar.addWindows(ws);
    }

    // ---------- open ----------

    function test_openOnlyPool() public {
        vm.expectRevert(Errors.NotPool.selector);
        leases.open(owner, 1, 2, 3, bytes32(0));
    }

    function test_openPausedAndLimits() public {
        vm.prank(guardian);
        config.pause(0);
        vm.prank(address(pool));
        vm.expectRevert(abi.encodeWithSelector(Errors.Paused.selector, 0));
        leases.open(owner, 1, 2, 3, bytes32(0));
        vm.prank(admin);
        config.unpause(0);

        vm.prank(address(pool));
        vm.expectRevert(Errors.InvalidParams.selector);
        leases.open(address(0), 1, 2, 3, bytes32(0));

        vm.startPrank(address(pool));
        for (uint256 i; i < 3; ++i) {
            leases.open(owner, 99, 2, 3, bytes32(0));
        }
        vm.expectRevert(Errors.InvalidParams.selector);
        leases.open(owner, 99, 2, 3, bytes32(0));
        vm.stopPrank();
        assertEq(leases.ownerOf(1), owner);
    }

    // ---------- health records ----------

    function test_recordHealthRules() public {
        uint256 id = _openReal(11);
        uint64 e = epochs.current();
        vm.startPrank(address(pool));
        vm.expectRevert(abi.encodeWithSelector(Errors.EpochMismatch.selector, e));
        leases.recordHealth(id, e, 0); // same epoch inside the minimum gap
        vm.warp(block.timestamp + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(Errors.EpochMismatch.selector, e + 5));
        leases.recordHealth(id, e + 5, 0); // not the current epoch
        leases.recordHealth(id, e, 1);
        vm.stopPrank();
        assertEq(leases.lease(id).lastProof, uint64(block.timestamp));
    }

    function test_recordHealthOnlyPool() public {
        uint256 id = _openReal(11);
        vm.expectRevert(Errors.NotPool.selector);
        leases.recordHealth(id, 0, 0);
    }

    // ---------- deadlines ----------

    function test_noDebtNoDeadline() public {
        uint256 id = _openReal(11);
        assertEq(leases.deadline(id), type(uint64).max);
        vm.expectRevert(Errors.LeaseNotLapsed.selector);
        leases.markLapsed(id);
    }

    function test_deadlineClosedStale() public {
        uint256 id = _openReal(11);
        _tier1(id);
        _borrow(id, 100e6);
        // No calendar windows: stale, treated as CLOSED, 12 hour interval.
        assertEq(leases.deadline(id), leases.lease(id).lastProof + 12 hours);
        vm.expectRevert(Errors.LeaseNotLapsed.selector);
        leases.markLapsed(id);
    }

    function test_deadlineOpenAndPreClose() public {
        uint256 id = _openReal(11);
        _tier1(id);
        _borrow(id, 100e6);
        uint64 t = uint64(block.timestamp);
        _window(t + 2 hours, t + 8 hours); // windows must start more than an hour ahead
        vm.warp(t + 3 hours);
        _refresh(id);
        assertEq(leases.deadline(id), leases.lease(id).lastProof + 4 hours);
        vm.warp(t + 7 hours); // inside the last 2 hours: PRE_CLOSE
        assertEq(leases.deadline(id), leases.lease(id).lastProof + 1 hours);
    }

    function test_deadlineCappedByNewEpoch() public {
        uint256 id = _openReal(11);
        _tier1(id);
        _borrow(id, 100e6);
        uint64 lastProof = leases.lease(id).lastProof;
        vm.warp(block.timestamp + 10 minutes);
        nvdaFeed.set(150e8, block.timestamp); // a big move opens a new price epoch
        assertTrue(epochs.poke());
        uint64 opened = epochs.epoch(epochs.current()).openedAt;
        assertEq(leases.deadline(id), opened + 30 minutes);
        assertLt(leases.deadline(id), lastProof + 12 hours);
    }

    // ---------- lapse, Lantern, reveal ----------

    function test_lapseRequestsLanternAndBlocksTier() public {
        uint256 id = _lapse();
        assertEq(uint8(leases.status(id)), uint8(LeaseRegistry.Status.LAPSED));
        assertTrue(lantern.requested(id));
        assertTrue(credit.lapsedOnRecord(id));
        assertEq(credit.tierOf(id), 0);
        vm.expectRevert(Errors.LeaseLapsed.selector);
        leases.requireActive(id);
        vm.expectRevert(Errors.LeaseLapsed.selector);
        leases.requireActiveOrFrozen(id);
    }

    function test_revealChecksBothKeys() public {
        uint256 id = _openReal(11);
        vm.expectRevert(Errors.LeaseNotLapsed.selector);
        leases.revealEscape(id, SECRET, VIEW);

        id = _lapse();
        vm.expectRevert(Errors.BadDecryptionShare.selector);
        leases.revealEscape(id, SECRET + 1, VIEW);
        vm.expectRevert(Errors.BadDecryptionShare.selector);
        leases.revealEscape(id, SECRET, VIEW + 1);
        leases.revealEscape(id, SECRET, VIEW);
        LeaseRegistry.Lease memory l = leases.lease(id);
        assertTrue(l.revealed);
        assertEq(l.leaseSecret, SECRET);
        assertEq(l.viewKey, VIEW);
    }

    function test_lanternShares() public {
        uint256 id = _lapse();
        (address m0,,) = lantern.members(0);
        vm.expectRevert(Errors.BadDecryptionShare.selector);
        lantern.submitShare(id, 0, 1, 2, ""); // not the member
        vm.expectRevert(Errors.BadDecryptionShare.selector);
        vm.prank(m0);
        lantern.submitShare(id, 9, 1, 2, ""); // bad index
        vm.expectRevert(Errors.BadDecryptionShare.selector);
        vm.prank(m0);
        lantern.submitShare(id + 1, 0, 1, 2, ""); // not requested
        vm.prank(m0);
        lantern.submitShare(id, 0, 1, 2, "");
        vm.expectRevert(Errors.BadDecryptionShare.selector);
        vm.prank(m0);
        lantern.submitShare(id, 0, 1, 2, ""); // twice
        assertEq(lantern.sharesSubmitted(id), 1);
    }

    function test_lanternRequestOnlyRegistry() public {
        vm.expectRevert(Errors.NotPool.selector);
        lantern.request(1);
    }

    function test_lanternGenesisAndRotation() public {
        LanternRegistry.Member[5] memory ms;
        for (uint256 i; i < 5; ++i) {
            ms[i] = LanternRegistry.Member(makeAddr(string.concat("m", vm.toString(i))), i + 1, i + 2);
        }
        vm.expectRevert(Errors.NotAdmin.selector);
        lantern.genesis(1, 2, ms, bytes32(0));
        vm.prank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        lantern.genesis(1, 2, ms, bytes32(0)); // already done

        LanternRegistry fresh = new LanternRegistry(config, address(leases));
        vm.prank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        fresh.genesis(0, 2, ms, bytes32(0)); // no key
        ms[3].account = address(0);
        vm.prank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        fresh.genesis(1, 2, ms, bytes32(0)); // empty member

        LanternRegistry.Member memory m = LanternRegistry.Member(makeAddr("new"), 9, 9);
        vm.expectRevert(Errors.NotAdmin.selector);
        lantern.rotateMember(0, m);
        vm.startPrank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        lantern.rotateMember(5, m);
        vm.expectRevert(Errors.InvalidParams.selector);
        lantern.rotateMember(0, LanternRegistry.Member(address(0), 1, 1));
        lantern.rotateMember(0, m);
        vm.stopPrank();
        (address a,,) = lantern.members(0);
        assertEq(a, m.account);
    }

    // ---------- freeze and retire ----------

    function test_freezeAndUnfreeze() public {
        uint256 id = _openReal(11);
        vm.expectRevert(Errors.NotGuardian.selector);
        leases.setFrozen(id, true);
        vm.expectRevert(Errors.InvalidParams.selector);
        vm.prank(guardian);
        leases.setFrozen(id, false); // not frozen
        vm.prank(guardian);
        leases.setFrozen(id, true);
        leases.requireActiveOrFrozen(id);
        vm.expectRevert(Errors.LeaseFrozen.selector);
        leases.requireActive(id);
        vm.expectRevert(Errors.InvalidParams.selector);
        vm.prank(guardian);
        leases.setFrozen(id, true); // already frozen
        vm.expectRevert(Errors.NotGuardian.selector);
        leases.setFrozen(id, false);
        vm.prank(admin);
        leases.setFrozen(id, false);
        leases.requireActive(id);
    }

    function test_retireNeedsZeroDebt() public {
        uint256 id = _openReal(11);
        _tier1(id);
        _borrow(id, 100e6);
        vm.prank(address(pool));
        vm.expectRevert(Errors.HasDebt.selector);
        leases.retire(id);

        uint256 id2 = _openReal(12);
        vm.expectRevert(Errors.NotPool.selector);
        leases.retire(id2);
        vm.prank(address(pool));
        leases.retire(id2);
        assertEq(uint8(leases.status(id2)), uint8(LeaseRegistry.Status.RETIRED));
        assertEq(leases.leasesOfOwner(12), 0);
        vm.expectRevert(Errors.LeaseRetired.selector);
        leases.requireActive(id2);
        vm.expectRevert(Errors.LeaseRetired.selector);
        leases.requireActiveOrFrozen(id2);
        assertEq(leases.deadline(id2), type(uint64).max);
    }
}
