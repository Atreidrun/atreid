// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {OracleRouter} from "../OracleRouter.sol";
import {RiskEngine} from "../RiskEngine.sol";
import {MarketCalendar} from "../MarketCalendar.sol";
import {Errors} from "../libraries/Errors.sol";
import {SLOTS} from "../libraries/Slots.sol";

/// docs/18 section 6. Reference price snapshots. A new epoch opens when any price moves
/// epochMoveBps or more from the snapshot, when a price goes stale or comes back, or when the session changes.
/// Stale prices are stored as 0, which the circuits reject for any non-zero balance.
contract PriceEpochs {
    uint256 public constant BPS = 10_000;

    struct Epoch {
        uint64 openedAt;
        uint8 sessionState;
        bool sessionOpen; // OPEN and calendar fresh: Mode.ACTION uses open parameters
        bool closedAfterGrace; // Mode.LIQUIDATION uses closed parameters
        uint128[SLOTS] prices; // WAD per whole token, by slot; 0 = stale or unlisted
    }

    OracleRouter public immutable oracle;
    RiskEngine public immutable risk;
    MarketCalendar public immutable calendar;
    uint16 public immutable epochMoveBps;

    Epoch[] internal _epochs;

    event EpochOpened(uint64 indexed epoch, uint64 openedAt, uint8 sessionState, uint128[SLOTS] prices);

    constructor(OracleRouter oracle_, RiskEngine risk_, MarketCalendar calendar_, uint16 epochMoveBps_) {
        if (epochMoveBps_ == 0 || epochMoveBps_ >= BPS) revert Errors.InvalidParams();
        oracle = oracle_;
        risk = risk_;
        calendar = calendar_;
        epochMoveBps = epochMoveBps_;
        _open(_snapshot());
    }

    function current() public view returns (uint64) {
        return uint64(_epochs.length - 1);
    }

    function epoch(uint64 id) external view returns (Epoch memory) {
        return _epochs[id];
    }

    function count() external view returns (uint256) {
        return _epochs.length;
    }

    /// Opening time of the first epoch after `id`, or 0 if `id` is the latest.
    function nextOpenedAt(uint64 id) external view returns (uint64) {
        return id + 1 < _epochs.length ? _epochs[id + 1].openedAt : 0;
    }

    /// Anyone. Returns true if a new epoch was opened.
    function poke() external returns (bool) {
        Epoch memory s = _snapshot();
        Epoch storage c = _epochs[_epochs.length - 1];
        if (_changed(c, s)) {
            _open(s);
            return true;
        }
        return false;
    }

    function wouldOpen() external view returns (bool) {
        return _changed(_epochs[_epochs.length - 1], _snapshot());
    }

    function _changed(Epoch storage c, Epoch memory s) internal view returns (bool) {
        if (
            c.sessionState != s.sessionState || c.sessionOpen != s.sessionOpen
                || c.closedAfterGrace != s.closedAfterGrace
        ) {
            return true;
        }
        for (uint256 i; i < SLOTS; ++i) {
            uint256 a = c.prices[i];
            uint256 b = s.prices[i];
            if (a == b) continue;
            if (a == 0 || b == 0) return true;
            uint256 diff = a > b ? a - b : b - a;
            if (diff * BPS >= a * epochMoveBps) return true;
        }
        return false;
    }

    function _snapshot() internal view returns (Epoch memory e) {
        MarketCalendar.Session memory s = calendar.currentSession();
        (,,,,, uint32 grace,) = risk.g();
        e.openedAt = uint64(block.timestamp);
        e.sessionState = uint8(s.state);
        e.sessionOpen = s.state == MarketCalendar.State.OPEN && !s.calendarStale;
        e.closedAfterGrace = s.calendarStale
            || (s.state == MarketCalendar.State.CLOSED && block.timestamp >= uint256(s.closedSince) + grace);
        uint256 n = risk.assetCount();
        for (uint256 i; i < n; ++i) {
            address a = risk.assets(i);
            (, uint8 slot,,,,,,,,) = risk.params(a);
            (uint256 p, bool stale,) = oracle.getPrice(a);
            e.prices[slot] = stale ? 0 : uint128(p);
        }
    }

    function _open(Epoch memory e) internal {
        _epochs.push(e);
        emit EpochOpened(uint64(_epochs.length - 1), e.openedAt, e.sessionState, e.prices);
    }
}
