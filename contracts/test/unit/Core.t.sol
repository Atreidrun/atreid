// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {OracleRouter} from "../../src/OracleRouter.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";
import {Errors} from "../../src/libraries/Errors.sol";

contract ConfigTest is Base {
    function test_guardianPausesAdminUnpauses() public {
        vm.prank(guardian);
        config.pause(1);
        assertTrue(config.pausedNewBorrows());
        vm.prank(guardian);
        vm.expectRevert(Errors.NotAdmin.selector);
        config.unpause(1);
        vm.prank(admin);
        config.unpause(1);
        assertFalse(config.pausedNewBorrows());
    }

    function test_strangerCannotPause() public {
        vm.expectRevert(Errors.NotGuardian.selector);
        config.pause(0);
    }
}

contract CalendarTest is Base {
    function _windows() internal view returns (MarketCalendar.Window[] memory ws) {
        ws = new MarketCalendar.Window[](2);
        uint64 t = uint64(block.timestamp) + 1 days;
        ws[0] = MarketCalendar.Window(t, t + 6.5 hours);
        ws[1] = MarketCalendar.Window(t + 1 days, t + 1 days + 6.5 hours);
    }

    function test_sessionStates() public {
        MarketCalendar.Window[] memory ws = _windows();
        vm.prank(calendarKeeper);
        calendar.addWindows(ws);

        MarketCalendar.Session memory s = calendar.sessionAt(ws[0].openTs - 1);
        assertEq(uint8(s.state), uint8(MarketCalendar.State.CLOSED));
        assertEq(s.nextOpen, ws[0].openTs);

        s = calendar.sessionAt(ws[0].openTs);
        assertEq(uint8(s.state), uint8(MarketCalendar.State.OPEN));

        s = calendar.sessionAt(ws[0].closeTs - 7200);
        assertEq(uint8(s.state), uint8(MarketCalendar.State.PRE_CLOSE));

        s = calendar.sessionAt(ws[0].closeTs);
        assertEq(uint8(s.state), uint8(MarketCalendar.State.CLOSED));
        assertEq(s.closedSince, ws[0].closeTs);
        assertFalse(s.calendarStale);

        s = calendar.sessionAt(ws[1].closeTs);
        assertTrue(s.calendarStale);
    }

    function test_rejectsBadWindows() public {
        MarketCalendar.Window[] memory ws = _windows();
        ws[1].openTs = ws[0].closeTs; // not strictly after
        vm.prank(calendarKeeper);
        vm.expectRevert(Errors.CalendarOrder.selector);
        calendar.addWindows(ws);

        ws = new MarketCalendar.Window[](1);
        ws[0] = MarketCalendar.Window(uint64(block.timestamp) + 10 minutes, uint64(block.timestamp) + 2 hours);
        vm.prank(calendarKeeper);
        vm.expectRevert(Errors.CalendarOrder.selector);
        calendar.addWindows(ws);
    }

    function test_emergencyClosed() public {
        vm.prank(calendarKeeper);
        calendar.addWindows(_windows());
        vm.prank(guardian);
        calendar.setEmergencyClosed(true);
        MarketCalendar.Session memory s = calendar.sessionAt(_windows()[0].openTs + 1);
        assertEq(uint8(s.state), uint8(MarketCalendar.State.CLOSED));
        vm.prank(guardian);
        vm.expectRevert(Errors.NotAdmin.selector);
        calendar.setEmergencyClosed(false);
    }
}

contract OracleTest is Base {
    function _setFeed() internal {
        vm.prank(admin);
        oracle.setFeed(address(nvda), OracleRouter.FeedConfig(address(nvdaFeed), 0, bytes4(0), 0, 3600, 3 days, false));
    }

    function test_usdgDefaultsToOne() public view {
        (uint256 p, bool stale,) = oracle.getPrice(address(usdg));
        assertEq(p, 1e18);
        assertFalse(stale);
    }

    function test_normalizesPrice() public {
        _setFeed();
        (uint256 p, bool stale,) = oracle.getPrice(address(nvda));
        assertEq(p, 180e18);
        assertFalse(stale); // calendar empty, so CLOSED heartbeat applies
    }

    function test_staleAndBadAnswers() public {
        _setFeed();
        vm.warp(block.timestamp + 3 days + 1);
        (, bool stale,) = oracle.getPrice(address(nvda));
        assertTrue(stale);
        nvdaFeed.set(-1, block.timestamp);
        (uint256 p, bool s2,) = oracle.getPrice(address(nvda));
        assertEq(p, 0);
        assertTrue(s2);
        nvdaFeed.setReverts(true);
        (, bool s3,) = oracle.getPrice(address(nvda));
        assertTrue(s3);
    }
}

contract RegistryTest is Base {
    function test_tierUpgradeNeedsDelayAndOneStep() public {
        vm.prank(pool);
        vm.expectRevert(Errors.InvalidParams.selector);
        registry.proposeTierFromProof(1, 2, 0);

        vm.prank(pool);
        registry.proposeTierFromProof(1, 1, 0);
        vm.expectRevert(Errors.InvalidParams.selector);
        registry.applyTier(1);
        vm.warp(block.timestamp + 1 days);
        registry.applyTier(1);
        assertEq(registry.tierOf(1), 1);
    }

    function test_lapseBlocksUpgrades() public {
        _setTier(1, 1);
        vm.prank(pool);
        registry.downgrade(1, 0, true);
        vm.prank(pool);
        vm.expectRevert(Errors.InvalidParams.selector);
        registry.proposeTierFromProof(1, 1, 0);
    }

    function test_guardianVeto() public {
        vm.prank(pool);
        registry.proposeTierFromProof(1, 1, 0);
        vm.prank(guardian);
        registry.vetoTier(1);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(Errors.InvalidParams.selector);
        registry.applyTier(1);
    }
}

contract RiskEngineTest is Base {
    function _nvdaParams() internal pure returns (RiskEngine.AssetParams memory) {
        return RiskEngine.AssetParams(true, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 100_000e18);
    }

    function test_listAndSlots() public {
        vm.prank(admin);
        risk.listAsset(address(nvda), _nvdaParams());
        (, uint8 slot, uint8 dec,,,,,,,) = risk.params(address(nvda));
        assertEq(slot, 1);
        assertEq(dec, 18);
    }

    function test_rejectsBonusThatRaisesTension() public {
        RiskEngine.AssetParams memory p = _nvdaParams();
        p.reelBonusBps = 1500;
        p.ltOpenBps = 9000;
        p.ltvOpenBps = 8000;
        vm.prank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        risk.listAsset(address(nvda), p);
    }

    function test_paramsHashChangesWithParams() public {
        vm.prank(admin);
        risk.listAsset(address(nvda), _nvdaParams());
        bytes32 h = risk.paramsHash();
        RiskEngine.AssetParams memory p = _nvdaParams();
        p.ltvOpenBps = 4500;
        vm.prank(admin);
        risk.updateAsset(address(nvda), p);
        assertTrue(risk.paramsHash() != h);
    }
}
