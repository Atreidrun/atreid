// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AnchorVault} from "../AnchorVault.sol";
import {AtreidConfig} from "../AtreidConfig.sol";

/// Testnet add-on ("Idle yield routing"). A lender wrapper that keeps its USDG in the Anchor Vault while agents
/// need it and moves part of it to one reserve strategy while they don't.
///
/// Deposits always go into the Anchor Vault first: agents come first. rebalance() (anyone may call it) then
/// looks at the vault's utilization:
///  - below lowUtilWad, it moves USDG from the vault into the strategy, up to maxStrategyBps of the router's
///    value, and never so much that the vault's utilization would rise above the midpoint of the band;
///  - above highUtilWad, it moves everything in the strategy back into the vault, which adds idle USDG for
///    lenders and borrowers alike;
///  - in between, it holds. The band keeps it from moving money back and forth.
///
/// The strategy is fixed at deploy (an ERC-4626 vault over USDG) and cannot be changed. On testnet it is a
/// mock reserve; on mainnet nothing is routed until a strategy passes the chain fact checks (R1). The strategy
/// is outside risk: if it loses money, router holders lose it. Withdrawals take from the strategy first, then
/// from the vault's idle USDG.
///
/// Shares are internal and priced on the router's value with a virtual offset (1e6 virtual shares, 1 virtual
/// unit) so a first depositor cannot profit from inflating the share price. There is no owner, no admin
/// function and no upgrade path; USDG can only go to the vault, to the strategy, or back to a shareholder.
contract YieldRouter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;
    /// Moves smaller than this (1 USDG) are skipped.
    uint256 public constant MIN_MOVE = 1e6;
    /// Most of the router that may sit in the strategy: 50%.
    uint16 public constant MAX_STRATEGY_BPS_LIMIT = 5000;

    AnchorVault public immutable vault;
    IERC4626 public immutable strategy;
    AtreidConfig public immutable config;
    IERC20 public immutable usdg;
    uint16 public immutable maxStrategyBps;
    uint256 public immutable lowUtilWad;
    uint256 public immutable highUtilWad;
    /// Cap on the router's value, in USDG (6 decimals).
    uint256 public immutable cap;

    mapping(address user => uint256) internal _shares;
    uint256 public totalShares;
    uint64 public lastRebalance;

    event Deposited(address indexed user, uint256 assets, uint256 shares);
    event Withdrawn(address indexed user, uint256 assets, uint256 shares, address receiver, uint256 fromStrategy);
    event Rebalanced(
        uint256 utilizationWad, uint256 toStrategy, uint256 toVault, uint256 anchorValue, uint256 strategyValue
    );

    error InvalidParams();
    error ZeroAmount();
    error ZeroShares();
    error ZeroAssets();
    error ZeroReceiver();
    error DepositsPaused();
    error CapExceeded(uint256 value, uint256 cap);
    error VaultDepositLimit(uint256 max);
    error NothingCredited();
    error InsufficientShares(uint256 have, uint256 want);
    error InsufficientLiquidity(uint256 available);

    constructor(
        AnchorVault vault_,
        IERC4626 strategy_,
        AtreidConfig config_,
        uint16 maxStrategyBps_,
        uint256 lowUtilWad_,
        uint256 highUtilWad_,
        uint256 cap_
    ) {
        if (address(vault_) == address(0) || address(strategy_) == address(0)) {
            revert InvalidParams();
        }
        if (address(vault_.config()) != address(config_)) revert InvalidParams();
        if (strategy_.asset() != vault_.asset()) revert InvalidParams();
        if (maxStrategyBps_ == 0 || maxStrategyBps_ > MAX_STRATEGY_BPS_LIMIT) revert InvalidParams();
        if (lowUtilWad_ == 0 || lowUtilWad_ >= highUtilWad_ || highUtilWad_ >= WAD || cap_ == 0) {
            revert InvalidParams();
        }
        vault = vault_;
        strategy = strategy_;
        config = config_;
        usdg = IERC20(vault_.asset());
        maxStrategyBps = maxStrategyBps_;
        lowUtilWad = lowUtilWad_;
        highUtilWad = highUtilWad_;
        cap = cap_;
    }

    // ---------- lender ----------

    /// Deposits USDG into the Anchor Vault on the router's behalf. Shares are priced on the value credited.
    function deposit(uint256 assets) external nonReentrant returns (uint256 shares) {
        if (assets == 0) revert ZeroAmount();
        if (config.pausedDeposits()) revert DepositsPaused();
        vault.accrue();
        uint256 maxIn = vault.maxDeposit(address(this));
        if (assets > maxIn) revert VaultDepositLimit(maxIn);
        uint256 before = totalValue();
        usdg.safeTransferFrom(msg.sender, address(this), assets);
        usdg.forceApprove(address(vault), assets);
        vault.deposit(assets, address(this));
        uint256 afterValue = totalValue();
        if (afterValue <= before) revert NothingCredited();
        if (afterValue > cap) revert CapExceeded(afterValue, cap);
        uint256 credited = afterValue - before;
        shares = Math.mulDiv(credited, totalShares + VIRTUAL_SHARES, before + VIRTUAL_ASSETS);
        if (shares == 0) revert ZeroShares();
        totalShares += shares;
        _shares[msg.sender] += shares;
        emit Deposited(msg.sender, assets, shares);
    }

    /// Burns shares and pays their USDG value to `receiver`, from the strategy first, then from the vault.
    function withdraw(uint256 shares, address receiver) external nonReentrant returns (uint256 assets) {
        if (shares == 0) revert ZeroAmount();
        if (receiver == address(0)) revert ZeroReceiver();
        uint256 have = _shares[msg.sender];
        if (shares > have) revert InsufficientShares(have, shares);
        vault.accrue();
        assets = Math.mulDiv(shares, totalValue() + VIRTUAL_ASSETS, totalShares + VIRTUAL_SHARES);
        if (assets == 0) revert ZeroAssets();

        uint256 fromStrategy = Math.min(assets, strategy.maxWithdraw(address(this)));
        uint256 fromVault = assets - fromStrategy;
        uint256 vaultLiquid = vault.maxWithdraw(address(this));
        if (fromVault > vaultLiquid) revert InsufficientLiquidity(fromStrategy + vaultLiquid);

        _shares[msg.sender] = have - shares;
        totalShares -= shares;
        if (fromStrategy != 0) strategy.withdraw(fromStrategy, receiver, address(this));
        if (fromVault != 0) vault.withdraw(fromVault, receiver, address(this));
        emit Withdrawn(msg.sender, assets, shares, receiver, fromStrategy);
    }

    // ---------- routing ----------

    /// Anyone. Moves USDG between the vault and the strategy by the vault's utilization (see the contract notes).
    function rebalance() external nonReentrant returns (uint256 toStrategy, uint256 toVault) {
        vault.accrue();
        uint256 u = vault.utilizationWad();
        uint256 inStrategy = strategyValue();
        if (u < lowUtilWad) {
            uint256 target = Math.mulDiv(totalValue(), maxStrategyBps, BPS);
            if (target > inStrategy) {
                uint256 want = target - inStrategy;
                // Keep the vault's utilization at or under the middle of the band after the move:
                // debt / (assets - m) <= mid  <=>  m <= assets - debt / mid.
                uint256 mid = (lowUtilWad + highUtilWad) / 2;
                uint256 ta = vault.totalAssets();
                uint256 floorAssets = Math.mulDiv(vault.totalDebt(), WAD, mid, Math.Rounding.Ceil);
                uint256 room = ta > floorAssets ? ta - floorAssets : 0;
                toStrategy = Math.min(Math.min(want, room), vault.maxWithdraw(address(this)));
                if (toStrategy >= MIN_MOVE) {
                    vault.withdraw(toStrategy, address(this), address(this));
                    usdg.forceApprove(address(strategy), toStrategy);
                    strategy.deposit(toStrategy, address(this));
                } else {
                    toStrategy = 0;
                }
            }
        } else if (u > highUtilWad && inStrategy != 0) {
            toVault =
                Math.min(Math.min(inStrategy, strategy.maxWithdraw(address(this))), vault.maxDeposit(address(this)));
            if (toVault >= MIN_MOVE) {
                strategy.withdraw(toVault, address(this), address(this));
                usdg.forceApprove(address(vault), toVault);
                vault.deposit(toVault, address(this));
            } else {
                toVault = 0;
            }
        }
        lastRebalance = uint64(block.timestamp);
        emit Rebalanced(u, toStrategy, toVault, anchorValue(), strategyValue());
    }

    // ---------- views ----------

    function anchorValue() public view returns (uint256) {
        return vault.convertToAssets(vault.balanceOf(address(this)));
    }

    function strategyValue() public view returns (uint256) {
        return strategy.convertToAssets(strategy.balanceOf(address(this)));
    }

    function totalValue() public view returns (uint256) {
        return anchorValue() + strategyValue();
    }

    function sharesOf(address user) external view returns (uint256) {
        return _shares[user];
    }

    function balanceOf(address user) external view returns (uint256) {
        return Math.mulDiv(_shares[user], totalValue() + VIRTUAL_ASSETS, totalShares + VIRTUAL_SHARES);
    }

    /// USDG per share as a WAD: 1e18 means one USDG per 1e12 shares, the price of an empty router.
    function sharePriceWad() external view returns (uint256) {
        return Math.mulDiv(totalValue() + VIRTUAL_ASSETS, 1e24, totalShares + VIRTUAL_SHARES);
    }

    /// What rebalance would do now: 0 hold, 1 move to the strategy, 2 move back to the vault.
    function mode() external view returns (uint8) {
        uint256 u = vault.utilizationWad();
        if (u < lowUtilWad && strategyValue() < Math.mulDiv(totalValue(), maxStrategyBps, BPS)) return 1;
        if (u > highUtilWad && strategyValue() != 0) return 2;
        return 0;
    }

    /// USDG a holder could take out right now: strategy liquidity plus the vault's idle for the router.
    function liquidNow() external view returns (uint256) {
        return strategy.maxWithdraw(address(this)) + vault.maxWithdraw(address(this));
    }
}
