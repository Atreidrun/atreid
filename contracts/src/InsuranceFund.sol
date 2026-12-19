// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Errors} from "./libraries/Errors.sol";

/// docs/04 section 7. A limited reserve. The only way out is cover(), to the vault.
contract InsuranceFund is ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdg;
    address public immutable vault;

    event Covered(uint256 requested, uint256 paid);

    /// vault_ is the precomputed AnchorVault address.
    constructor(IERC20 usdg_, address vault_) {
        usdg = usdg_;
        vault = vault_;
    }

    function cover(uint256 amount) external nonReentrant returns (uint256 paid) {
        if (msg.sender != vault) revert Errors.NotPool();
        uint256 bal = usdg.balanceOf(address(this));
        paid = amount < bal ? amount : bal;
        if (paid != 0) usdg.safeTransfer(vault, paid);
        emit Covered(amount, paid);
    }
}
