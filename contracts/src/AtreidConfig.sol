// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AccessControlEnumerable} from "@openzeppelin/contracts/access/extensions/AccessControlEnumerable.sol";
import {Errors} from "./libraries/Errors.sol";

/// docs/04 section 1. Roles and pause switches. Not upgradeable.
contract AtreidConfig is AccessControlEnumerable {
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");
    bytes32 public constant CALENDAR_ROLE = keccak256("CALENDAR_ROLE");
    bytes32 public constant KEEPER_ROLE = keccak256("KEEPER_ROLE");

    uint8 public constant PAUSE_NEW_LEASES = 0;
    uint8 public constant PAUSE_NEW_BORROWS = 1;
    uint8 public constant PAUSE_DEPOSITS = 2;

    bool public pausedNewLeases;
    bool public pausedNewBorrows;
    bool public pausedDeposits;

    event Paused(uint8 flag, address by);
    event Unpaused(uint8 flag, address by);

    constructor(address admin) {
        if (admin == address(0)) revert Errors.InvalidParams();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function isAdmin(address a) public view returns (bool) {
        return hasRole(DEFAULT_ADMIN_ROLE, a);
    }

    function isGuardianOrAdmin(address a) public view returns (bool) {
        return hasRole(GUARDIAN_ROLE, a) || hasRole(DEFAULT_ADMIN_ROLE, a);
    }

    function pause(uint8 flag) external {
        if (!isGuardianOrAdmin(msg.sender)) revert Errors.NotGuardian();
        _set(flag, true);
        emit Paused(flag, msg.sender);
    }

    function unpause(uint8 flag) external {
        if (!isAdmin(msg.sender)) revert Errors.NotAdmin();
        _set(flag, false);
        emit Unpaused(flag, msg.sender);
    }

    function _set(uint8 flag, bool v) internal {
        if (flag == PAUSE_NEW_LEASES) pausedNewLeases = v;
        else if (flag == PAUSE_NEW_BORROWS) pausedNewBorrows = v;
        else if (flag == PAUSE_DEPOSITS) pausedDeposits = v;
        else revert Errors.InvalidParams();
    }
}
