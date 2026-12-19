// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "./VeilBase.t.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";
import {OracleRouter} from "../../src/OracleRouter.sol";
import {CreditRegistry} from "../../src/CreditRegistry.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {SLOTS} from "../../src/libraries/Slots.sol";
import {MockERC20, MockAggregator} from "../mocks/Mocks.sol";

/// A token with a share multiplier (stock splits on tokenized shares).
contract MultToken is MockERC20 {
    uint256 public mult = 2e18;
    bool public broken;

    constructor() MockERC20("Split", "SPLT", 18) {}

    function multiplier() external view returns (uint256) {
        require(!broken, "no");
        return mult;
    }

    function setBroken(bool b) external {
        broken = b;
    }
}

/// A feed whose decimals() reverts.
contract NoDecimalsFeed {
    function decimals() external pure returns (uint8) {
        revert("down");
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 1e8, block.timestamp, block.timestamp, 1);
    }
}

/// Admin rules and edge paths of RiskEngine, OracleRouter and CreditRegistry.
contract CoreRulesTest is VeilBase {
    address keeper = makeAddr("keeper");

    function _p() internal pure returns (RiskEngine.AssetParams memory) {
        return RiskEngine.AssetParams(true, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 2500e18);
    }

    function _feed(address feed) internal pure returns (OracleRouter.FeedConfig memory) {
        return OracleRouter.FeedConfig(feed, 0, bytes4(0), 0, 3600, 3 days, false);
    }

    // ---------- RiskEngine ----------

    function test_listAssetRules() public {
        MockERC20 t = new MockERC20("T", "T", 18);
        vm.expectRevert(Errors.NotAdmin.selector);
        risk.listAsset(address(t), _p());
        vm.startPrank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        risk.listAsset(address(nvda), _p()); // already listed
        RiskEngine.AssetParams memory bad = _p();
        bad.ltOpenBps = 5200; // too close to LTV
        vm.expectRevert(Errors.InvalidParams.selector);
        risk.listAsset(address(t), bad);
        bad = _p();
        bad.reelBonusBps = 2000;
        vm.expectRevert(Errors.InvalidParams.selector);
        risk.listAsset(address(t), bad);
        while (risk.assetCount() < risk.MAX_ASSETS()) {
            risk.listAsset(address(new MockERC20("X", "X", 18)), _p());
        }
        vm.expectRevert(Errors.InvalidParams.selector);
        risk.listAsset(address(t), _p()); // every slot used
        vm.stopPrank();
        assertEq(risk.assetCount(), SLOTS);
    }

    function test_updateAssetRules() public {
        vm.expectRevert(Errors.NotAdmin.selector);
        risk.updateAsset(address(nvda), _p());
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, address(1)));
        risk.updateAsset(address(1), _p());
        vm.expectRevert(Errors.InvalidParams.selector);
        risk.updateAsset(address(usdg), _p());
        RiskEngine.AssetParams memory p = _p();
        p.enabled = false;
        bytes32 before = risk.paramsHash();
        risk.updateAsset(address(nvda), p);
        vm.stopPrank();
        assertTrue(risk.paramsHash() != before);
    }

    function test_setGlobalRules() public {
        RiskEngine.GlobalParams memory g = RiskEngine.GlobalParams(3000, 100, 5000, 1.05e18, 10e18, 7200, 2000);
        vm.expectRevert(Errors.NotAdmin.selector);
        risk.setGlobal(g);
        vm.startPrank(admin);
        g.closeFactorBps = 0;
        vm.expectRevert(Errors.InvalidParams.selector);
        risk.setGlobal(g);
        g.closeFactorBps = 5000;
        g.fullCloseTensionWad = 0.9e18;
        vm.expectRevert(Errors.InvalidParams.selector);
        risk.setGlobal(g);
        g.fullCloseTensionWad = 1.1e18;
        risk.setGlobal(g);
        vm.stopPrank();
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

    function test_sessionParamsBySession() public {
        // Stale calendar: closed after grace, closed parameters everywhere.
        (uint16[SLOTS] memory ltv, uint16[SLOTS] memory lt, uint16[SLOTS] memory liq) = risk.currentSessionParams();
        assertEq(ltv[1], 3500);
        assertEq(lt[1], 5000);
        assertEq(liq[1], 5000);

        uint64 t = uint64(block.timestamp);
        _window(t + 2 hours, t + 10 hours);
        vm.warp(t + 3 hours); // OPEN
        (ltv, lt, liq) = risk.currentSessionParams();
        assertEq(ltv[1], 5000);
        assertEq(lt[1], 6500);
        assertEq(liq[1], 6500);

        vm.prank(admin);
        risk.updateAsset(address(nvda), RiskEngine.AssetParams(false, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 2500e18));
        (ltv, lt, liq) = risk.currentSessionParams();
        assertEq(ltv[1], 0); // disabled: no new borrowing on it
        assertEq(lt[1], 5000);
        assertEq(liq[1], 5000);
    }

    // ---------- OracleRouter ----------

    function test_setFeedRules() public {
        vm.expectRevert(Errors.NotAdmin.selector);
        oracle.setFeed(address(nvda), _feed(address(nvdaFeed)));
        vm.startPrank(admin);
        OracleRouter.FeedConfig memory c = _feed(address(nvdaFeed));
        c.heartbeatOpen = 0;
        vm.expectRevert(Errors.InvalidParams.selector);
        oracle.setFeed(address(nvda), c);
        c = _feed(address(nvdaFeed));
        c.heartbeatClosed = 10;
        vm.expectRevert(Errors.InvalidParams.selector);
        oracle.setFeed(address(nvda), c);
        c = _feed(address(nvdaFeed));
        c.multiplierMode = 2;
        vm.expectRevert(Errors.InvalidParams.selector);
        oracle.setFeed(address(nvda), c);
        vm.expectRevert(Errors.InvalidParams.selector);
        oracle.setFeed(address(nvda), _feed(address(0))); // only USDG may have no feed
        vm.expectRevert(Errors.InvalidParams.selector);
        oracle.setFeed(address(nvda), _feed(makeAddr("eoa")));
        oracle.setFeed(address(usdg), _feed(address(0)));
        vm.stopPrank();
        (uint256 p, bool stale,) = oracle.getPrice(address(usdg));
        assertEq(p, 1e18);
        assertFalse(stale);
    }

    function test_getPriceFailures() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, address(7)));
        oracle.getPrice(address(7));

        nvdaFeed.setReverts(true);
        (uint256 p, bool stale,) = oracle.getPrice(address(nvda));
        assertEq(p, 0);
        assertTrue(stale);
        nvdaFeed.setReverts(false);

        nvdaFeed.set(-1, block.timestamp);
        (p, stale,) = oracle.getPrice(address(nvda));
        assertTrue(stale);

        nvdaFeed.set(180e8, block.timestamp + 100); // timestamp ahead of the block: not stale
        (, stale,) = oracle.getPrice(address(nvda));
        assertFalse(stale);

        NoDecimalsFeed nd = new NoDecimalsFeed();
        MockERC20 t = new MockERC20("T", "T", 18);
        vm.prank(admin);
        vm.expectRevert(); // setFeed reads latestRoundData only, decimals fail later
        oracle.setFeed(address(t), OracleRouter.FeedConfig(address(nd), 0, bytes4(0), 0, 0, 0, false));
        vm.prank(admin);
        oracle.setFeed(address(t), _feed(address(nd)));
        (p, stale,) = oracle.getPrice(address(t));
        assertEq(p, 0);
        assertTrue(stale);
    }

    function test_priceMultiplier() public {
        MultToken t = new MultToken();
        MockAggregator f = new MockAggregator(8, "SPLT / USD", 100e8);
        vm.prank(admin);
        oracle.setFeed(
            address(t), OracleRouter.FeedConfig(address(f), 1, MultToken.multiplier.selector, 18, 3600, 3 days, false)
        );
        (uint256 p, bool stale,) = oracle.getPrice(address(t));
        assertEq(p, 200e18);
        assertFalse(stale);
        t.setBroken(true);
        (p, stale,) = oracle.getPrice(address(t));
        assertEq(p, 0);
        assertTrue(stale);
    }

    function test_heartbeatBySession() public {
        uint64 t = uint64(block.timestamp);
        _window(t + 2 hours, t + 10 hours);
        vm.warp(t + 3 hours);
        nvdaFeed.set(180e8, block.timestamp - 3601); // older than the open heartbeat
        (, bool stale,) = oracle.getPrice(address(nvda));
        assertTrue(stale);
        vm.warp(t + 11 hours); // closed: the longer heartbeat applies
        nvdaFeed.set(180e8, block.timestamp - 3601);
        (, stale,) = oracle.getPrice(address(nvda));
        assertFalse(stale);
    }

    // ---------- CreditRegistry ----------

    function test_tierConfigRules() public {
        CreditRegistry.TierConfig memory c = CreditRegistry.TierConfig(1000e6, 300);
        vm.expectRevert(Errors.NotAdmin.selector);
        credit.setTier(1, c);
        vm.startPrank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.setTier(4, c);
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.setTier(1, CreditRegistry.TierConfig(1000e6, 2500)); // premium too high
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.setTier(0, c); // tier 0 has no credit
        credit.setTier(2, CreditRegistry.TierConfig(2000e6, 250));
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.setTier(2, CreditRegistry.TierConfig(100e6, 250)); // below tier 1
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.setTier(1, CreditRegistry.TierConfig(3000e6, 300)); // above tier 2
        credit.setTier(1, c);
        vm.stopPrank();
    }

    function test_tierDelayAndCap() public {
        vm.expectRevert(Errors.NotAdmin.selector);
        credit.setTierDelay(7200);
        vm.expectRevert(Errors.NotAdmin.selector);
        credit.setMaxReachableTier(2);
        vm.startPrank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.setTierDelay(60);
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.setTierDelay(8 days);
        credit.setTierDelay(7200);
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.setMaxReachableTier(4);
        vm.stopPrank();
        assertEq(credit.tierDelay(), 7200);
        assertEq(credit.minTimeInTier(2), 14 days);
        assertEq(credit.minTimeInTier(3), 0);
    }

    function test_tierUpgradeRules() public {
        vm.expectRevert(Errors.NotPool.selector);
        credit.proposeTierFromProof(1, 1, 0);
        vm.startPrank(address(pool));
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.proposeTierFromProof(1, 2, 0); // must go one step
        credit.proposeTierFromProof(1, 1, 0);
        vm.stopPrank();
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.applyTier(1); // delay not over
        vm.warp(block.timestamp + credit.tierDelay());
        credit.applyTier(1);
        vm.prank(admin);
        credit.setMaxReachableTier(2);
        vm.prank(address(pool));
        vm.expectRevert(Errors.TierTooLow.selector);
        credit.proposeTierFromProof(1, 2, 0); // 7 days in tier 1 first

        vm.warp(block.timestamp + 7 days);
        vm.prank(address(pool));
        credit.proposeTierFromProof(1, 2, 0);
        vm.prank(admin);
        credit.setMaxReachableTier(1); // cap lowered before apply
        vm.warp(block.timestamp + credit.tierDelay());
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.applyTier(1);
    }

    function test_vetoAndDowngrade() public {
        vm.prank(address(pool));
        credit.proposeTierFromProof(1, 1, 0);
        vm.expectRevert(Errors.NotGuardian.selector);
        credit.vetoTier(1);
        vm.prank(guardian);
        credit.vetoTier(1);
        vm.warp(block.timestamp + credit.tierDelay());
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.applyTier(1);

        vm.expectRevert(Errors.NotGuardian.selector);
        credit.downgrade(1, 0, false);
        vm.prank(guardian);
        vm.expectRevert(Errors.InvalidParams.selector);
        credit.downgrade(1, 1, false); // not an upgrade path
        vm.prank(guardian);
        credit.downgrade(1, 0, true); // guardian cannot mark a lapse
        assertFalse(credit.lapsedOnRecord(1));
    }
}
