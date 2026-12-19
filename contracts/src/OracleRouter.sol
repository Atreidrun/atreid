// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {AtreidConfig} from "./AtreidConfig.sol";
import {MarketCalendar} from "./MarketCalendar.sol";
import {IAggregatorV3} from "./interfaces/IAggregatorV3.sol";
import {Errors} from "./libraries/Errors.sol";

/// docs/04 section 3.
contract OracleRouter {
    uint8 public constant MULTIPLIER_NONE = 0;
    uint8 public constant MULTIPLIER_APPLY = 1;

    struct FeedConfig {
        address feed;
        uint8 multiplierMode;
        bytes4 multiplierSelector;
        uint8 multiplierDecimals;
        uint32 heartbeatOpen;
        uint32 heartbeatClosed;
        bool set;
    }

    AtreidConfig public immutable config;
    MarketCalendar public immutable calendar;
    address public immutable usdg;
    mapping(address asset => FeedConfig) public feeds;

    event FeedSet(address asset, address feed, uint8 multiplierMode, uint32 heartbeatOpen, uint32 heartbeatClosed);

    constructor(AtreidConfig config_, MarketCalendar calendar_, address usdg_) {
        config = config_;
        calendar = calendar_;
        usdg = usdg_;
    }

    function setFeed(address asset, FeedConfig calldata cfg) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (cfg.heartbeatOpen == 0 || cfg.heartbeatClosed < cfg.heartbeatOpen) revert Errors.InvalidParams();
        if (cfg.multiplierMode > MULTIPLIER_APPLY) revert Errors.InvalidParams();
        if (cfg.feed == address(0)) {
            if (asset != usdg) revert Errors.InvalidParams();
        } else {
            if (cfg.feed.code.length == 0) revert Errors.InvalidParams();
            IAggregatorV3(cfg.feed).latestRoundData();
        }
        FeedConfig memory c = cfg;
        c.set = true;
        feeds[asset] = c;
        emit FeedSet(asset, cfg.feed, cfg.multiplierMode, cfg.heartbeatOpen, cfg.heartbeatClosed);
    }

    /// Price of one whole token in USD, WAD scale.
    function getPrice(address asset) external view returns (uint256 priceWad, bool stale, uint64 updatedAt) {
        FeedConfig memory c = feeds[asset];
        if (asset == usdg && c.feed == address(0)) return (1e18, false, uint64(block.timestamp));
        if (!c.set) revert Errors.AssetNotListed(asset);

        uint8 fd;
        int256 answer;
        uint256 upd;
        try IAggregatorV3(c.feed).decimals() returns (uint8 d) {
            fd = d;
        } catch {
            return (0, true, 0);
        }
        try IAggregatorV3(c.feed).latestRoundData() returns (uint80, int256 a, uint256, uint256 u, uint80) {
            answer = a;
            upd = u;
        } catch {
            return (0, true, 0);
        }
        if (answer <= 0 || upd == 0) return (0, true, uint64(upd));
        updatedAt = uint64(upd);
        if (c.multiplierMode == MULTIPLIER_APPLY) {
            (bool ok, bytes memory ret) = asset.staticcall(abi.encodeWithSelector(c.multiplierSelector));
            if (!ok || ret.length < 32) return (0, true, updatedAt);
            // One rounding step: answer x 1e18 x multiplier / (10^feedDecimals x 10^multiplierDecimals).
            priceWad = Math.mulDiv(
                uint256(answer) * 1e18, abi.decode(ret, (uint256)), 10 ** (uint256(fd) + c.multiplierDecimals)
            );
        } else {
            priceWad = uint256(answer) * 1e18 / 10 ** fd;
        }

        MarketCalendar.Session memory s = calendar.currentSession();
        uint256 hb = s.state == MarketCalendar.State.CLOSED ? c.heartbeatClosed : c.heartbeatOpen;
        stale = upd > block.timestamp ? false : block.timestamp - upd > hb;
    }
}
