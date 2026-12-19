// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// Testnet only: stand-in for a reserve strategy behind the YieldRouter add-on, an ERC-4626 vault over USDG.
/// It pays a fixed yearly rate on what it holds, but only out of a reserve that someone funded with
/// fundYield(): when the reserve runs out, the yield stops. The name starts with MOCK_. Nobody can move funds;
/// the rate is fixed at deploy.
contract MockReserveStrategy is ERC4626 {
    uint256 public immutable rateWad; // yearly, WAD
    uint256 public reserve; // USDG set aside for yield and not yet paid out
    uint64 public lastDrip;

    constructor(IERC20 usdg_, uint256 rateWad_) ERC4626(usdg_) ERC20("MOCK_Reserve strategy", "MOCK_RSV") {
        require(rateWad_ <= 0.2e18, "rate");
        rateWad = rateWad_;
        lastDrip = uint64(block.timestamp);
    }

    function fundYield(uint256 amount) external {
        _drip();
        SafeERC20.safeTransferFrom(IERC20(asset()), msg.sender, address(this), amount);
        reserve += amount;
    }

    /// Principal plus yield streamed out of the reserve so far.
    function totalAssets() public view override returns (uint256) {
        return IERC20(asset()).balanceOf(address(this)) - reserve + _pending();
    }

    function _pending() internal view returns (uint256) {
        uint256 principal = IERC20(asset()).balanceOf(address(this)) - reserve;
        uint256 y = Math.mulDiv(principal, rateWad * (block.timestamp - lastDrip), 365 days * 1e18);
        return y < reserve ? y : reserve;
    }

    function _drip() internal {
        reserve -= _pending();
        lastDrip = uint64(block.timestamp);
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        _drip();
        super._deposit(caller, receiver, assets, shares);
    }

    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
    {
        _drip();
        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}
