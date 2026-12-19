// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AtreidConfig} from "./AtreidConfig.sol";
import {Errors} from "./libraries/Errors.sol";

/// docs/04 section 2. Append-only session windows.
contract MarketCalendar {
    enum State {
        OPEN,
        PRE_CLOSE,
        CLOSED
    }

    struct Window {
        uint64 openTs;
        uint64 closeTs;
    }

    struct Session {
        State state;
        uint64 windowClose;
        uint64 nextOpen;
        uint64 closedSince;
        bool calendarStale;
    }

    AtreidConfig public immutable config;
    Window[] public windows;
    bool public emergencyClosed;
    uint64 public emergencyClosedSince;
    uint32 public preCloseSeconds = 7200;

    event WindowsAdded(uint256 fromIndex, uint256 count);
    event EmergencyClosed(bool on);
    event PreCloseSecondsSet(uint32 s);

    constructor(AtreidConfig config_) {
        config = config_;
    }

    function windowCount() external view returns (uint256) {
        return windows.length;
    }

    function addWindows(Window[] calldata ws) external {
        if (!config.hasRole(config.CALENDAR_ROLE(), msg.sender)) revert Errors.NotCalendar();
        uint256 from = windows.length;
        uint64 lastClose = from == 0 ? 0 : windows[from - 1].closeTs;
        for (uint256 i; i < ws.length; ++i) {
            Window calldata w = ws[i];
            if (
                w.openTs >= w.closeTs || w.closeTs - w.openTs > 12 hours || w.openTs <= lastClose
                    || w.openTs <= block.timestamp + 1 hours
            ) revert Errors.CalendarOrder();
            windows.push(w);
            lastClose = w.closeTs;
        }
        emit WindowsAdded(from, ws.length);
    }

    function setEmergencyClosed(bool v) external {
        if (v) {
            if (!config.isGuardianOrAdmin(msg.sender)) revert Errors.NotGuardian();
            if (!emergencyClosed) emergencyClosedSince = uint64(block.timestamp);
        } else {
            if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        }
        emergencyClosed = v;
        emit EmergencyClosed(v);
    }

    function setPreCloseSeconds(uint32 s) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (s < 1800 || s > 14400) revert Errors.InvalidParams();
        preCloseSeconds = s;
        emit PreCloseSecondsSet(s);
    }

    function currentSession() external view returns (Session memory) {
        return sessionAt(uint64(block.timestamp));
    }

    function sessionAt(uint64 t) public view returns (Session memory s) {
        uint256 n = windows.length;
        s.state = State.CLOSED;
        if (n == 0) {
            s.calendarStale = true;
            if (emergencyClosed) s.closedSince = emergencyClosedSince;
            return s;
        }
        // Index of the last window with openTs <= t, or n if none.
        uint256 lo = 0;
        uint256 hi = n;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (windows[mid].openTs <= t) lo = mid + 1;
            else hi = mid;
        }
        bool hasPrev = lo > 0;
        Window memory w = hasPrev ? windows[lo - 1] : Window(0, 0);
        s.nextOpen = lo < n ? windows[lo].openTs : 0;
        s.calendarStale = t >= windows[n - 1].closeTs;

        if (emergencyClosed) {
            s.closedSince = emergencyClosedSince;
            return s;
        }
        if (hasPrev && t < w.closeTs) {
            s.windowClose = w.closeTs;
            s.state = w.closeTs - t <= preCloseSeconds ? State.PRE_CLOSE : State.OPEN;
            return s;
        }
        s.closedSince = hasPrev ? w.closeTs : 0;
    }
}
