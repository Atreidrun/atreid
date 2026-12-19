// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AnchorVault} from "../AnchorVault.sol";
import {AtreidConfig} from "../AtreidConfig.sol";

/// Testnet add-on ("Tranches"). Splits one aUSDG position in the Anchor Vault into two classes.
///
/// Senior takes the vault's gains up to a target yearly coupon and is hit by losses last.
/// Junior takes the rest of the gains and absorbs losses first.
///
/// The coupon is a target, not a promise: it is paid only out of gains the vault really made, never out of
/// junior principal, and a period whose gain falls short of the coupon simply pays less. Junior principal
/// only falls when the aUSDG position itself loses value (a write off with a lender loss).
///
/// Holds aUSDG only; USDG passes straight through to the vault. Class balances are internal and cannot be
/// transferred. There is no owner, no role and no admin function, and the contract cannot be upgraded.
/// It does not change any core contract.
///
/// Share math uses a virtual offset (1e6 virtual shares, 1 virtual asset unit) so a first depositor cannot
/// profit from inflating the share price. One USDG deposited into an empty class mints 1e12 shares.
contract TrancheVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant YEAR = 365 days;
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;

    /// Highest allowed target senior coupon: 20% a year.
    uint256 public constant MAX_SENIOR_RATE_WAD = 0.2e18;
    /// Highest allowed subordination floor: 90%.
    uint16 public constant MAX_MIN_JUNIOR_BPS = 9000;

    AnchorVault public immutable vault;
    AtreidConfig public immutable config;
    IERC20 public immutable usdg;
    /// Target senior coupon per year, WAD (0.04e18 is 4% a year).
    uint256 public immutable seniorRateWad;
    /// Junior value must stay at least this share of the total, in basis points, after a senior deposit and
    /// after a junior withdrawal while senior shares are outstanding.
    uint16 public immutable minJuniorBps;
    /// Caps on class value, in USDG (6 decimals).
    uint256 public immutable seniorCap;
    uint256 public immutable juniorCap;

    mapping(address user => uint256) internal seniorShares;
    mapping(address user => uint256) internal juniorShares;
    uint256 internal totalSeniorShares;
    uint256 internal totalJuniorShares;

    /// Class values in USDG as of the last sync. seniorValue + juniorValue == lastTotal after every call.
    uint256 public seniorValue;
    uint256 public juniorValue;
    /// USDG value of the aUSDG held, as of the last sync.
    uint256 public lastTotal;
    uint64 public lastSync;

    event Deposited(address indexed user, bool senior, uint256 assets, uint256 shares);
    event Withdrawn(address indexed user, bool senior, uint256 assets, uint256 shares, address receiver);
    event Synced(uint256 seniorValue, uint256 juniorValue, uint256 gain, uint256 loss);

    error InvalidParams();
    error ZeroAmount();
    error ZeroShares();
    error ZeroAssets();
    error ZeroReceiver();
    error DepositsPaused();
    error NothingCredited();
    error VaultDepositLimit(uint256 max);
    error CapExceeded(bool senior, uint256 value, uint256 cap);
    error JuniorBelowFloor(uint256 juniorValue, uint256 seniorValue, uint16 minJuniorBps);
    error InsufficientShares(uint256 have, uint256 want);
    error InsufficientVaultLiquidity(uint256 available);

    constructor(
        AnchorVault vault_,
        AtreidConfig config_,
        uint256 seniorRateWad_,
        uint16 minJuniorBps_,
        uint256 seniorCap_,
        uint256 juniorCap_
    ) {
        if (address(vault_) == address(0) || address(config_) == address(0)) {
            revert InvalidParams();
        }
        if (address(vault_.config()) != address(config_)) revert InvalidParams();
        if (seniorRateWad_ > MAX_SENIOR_RATE_WAD) revert InvalidParams();
        if (minJuniorBps_ == 0 || minJuniorBps_ > MAX_MIN_JUNIOR_BPS) revert InvalidParams();
        vault = vault_;
        config = config_;
        usdg = IERC20(vault_.asset());
        seniorRateWad = seniorRateWad_;
        minJuniorBps = minJuniorBps_;
        seniorCap = seniorCap_;
        juniorCap = juniorCap_;
        lastSync = uint64(block.timestamp);
    }

    // ---------- mutating ----------

    /// Books the change in value of the aUSDG held since the last sync. Gains pay the senior coupon first
    /// (capped by the gain) and the rest goes to junior. Losses hit junior first, then senior.
    function sync() external nonReentrant {
        _sync();
    }

    /// Deposits USDG into the vault on behalf of one class. Shares are priced on the value actually credited.
    function deposit(bool senior, uint256 assets) external nonReentrant returns (uint256 shares) {
        if (assets == 0) revert ZeroAmount();
        if (config.pausedDeposits()) revert DepositsPaused();
        _sync();
        uint256 maxIn = vault.maxDeposit(address(this));
        if (assets > maxIn) revert VaultDepositLimit(maxIn);

        uint256 before = lastTotal;
        usdg.safeTransferFrom(msg.sender, address(this), assets);
        usdg.forceApprove(address(vault), assets);
        vault.deposit(assets, address(this));
        uint256 afterTotal = _held();
        if (afterTotal <= before) revert NothingCredited();
        uint256 credited = afterTotal - before;

        if (senior) {
            shares = _mintShares(credited, seniorValue, totalSeniorShares);
            uint256 v = seniorValue + credited;
            if (v > seniorCap) revert CapExceeded(true, v, seniorCap);
            seniorValue = v;
            totalSeniorShares += shares;
            seniorShares[msg.sender] += shares;
        } else {
            shares = _mintShares(credited, juniorValue, totalJuniorShares);
            uint256 v = juniorValue + credited;
            if (v > juniorCap) revert CapExceeded(false, v, juniorCap);
            juniorValue = v;
            totalJuniorShares += shares;
            juniorShares[msg.sender] += shares;
        }
        lastTotal = afterTotal;
        if (senior) _checkFloor();
        emit Deposited(msg.sender, senior, assets, shares);
    }

    /// Burns class shares and sends their USDG value from the vault to `receiver`. Reverts with
    /// InsufficientVaultLiquidity when the vault does not hold enough idle USDG right now.
    function withdraw(bool senior, uint256 shares, address receiver) external nonReentrant returns (uint256 assets) {
        if (shares == 0) revert ZeroAmount();
        if (receiver == address(0)) revert ZeroReceiver();
        uint256 have = senior ? seniorShares[msg.sender] : juniorShares[msg.sender];
        if (shares > have) revert InsufficientShares(have, shares);
        _sync();

        uint256 value = senior ? seniorValue : juniorValue;
        uint256 supply = senior ? totalSeniorShares : totalJuniorShares;
        // shares <= supply, so assets <= value.
        assets = Math.mulDiv(shares, value + VIRTUAL_ASSETS, supply + VIRTUAL_SHARES);
        if (assets == 0) revert ZeroAssets();
        uint256 liquid = vault.maxWithdraw(address(this));
        if (assets > liquid) revert InsufficientVaultLiquidity(liquid);

        uint256 before = lastTotal;
        vault.withdraw(assets, receiver, address(this));
        uint256 afterTotal = _held();
        // The class pays the real drop in value (the vault rounds the shares it burns up), capped at its value.
        uint256 charge = Math.min(before - Math.min(afterTotal, before), value);

        if (senior) {
            seniorValue = value - charge;
            totalSeniorShares = supply - shares;
            seniorShares[msg.sender] = have - shares;
        } else {
            juniorValue = value - charge;
            totalJuniorShares = supply - shares;
            juniorShares[msg.sender] = have - shares;
        }
        // Any rounding the class did not pay is booked now through the usual order (no coupon: no time passed).
        lastTotal = before - charge;
        _book(afterTotal);
        // Only while senior holders exist: rounding dust left in an empty senior class must not lock junior.
        if (!senior && totalSeniorShares != 0) _checkFloor();
        emit Withdrawn(msg.sender, senior, assets, shares, receiver);
    }

    // ---------- views ----------

    /// Class value in USDG as if sync ran now.
    function classValue(bool senior) external view returns (uint256) {
        (uint256 s, uint256 j,,) = _project(_held());
        return senior ? s : j;
    }

    /// Price of one whole share (1e12 shares, what one USDG bought in an empty class) in USDG, WAD scale:
    /// 1e18 means 1.0 USDG. Projected as if sync ran now.
    function sharePriceWad(bool senior) external view returns (uint256) {
        (uint256 s, uint256 j,,) = _project(_held());
        return senior
            ? Math.mulDiv(s + VIRTUAL_ASSETS, 1e24, totalSeniorShares + VIRTUAL_SHARES)
            : Math.mulDiv(j + VIRTUAL_ASSETS, 1e24, totalJuniorShares + VIRTUAL_SHARES);
    }

    /// What `user` would receive for all their shares of one class, in USDG, as if sync ran now. Ignores
    /// vault liquidity and the junior floor.
    function balanceOf(bool senior, address user) external view returns (uint256) {
        (uint256 s, uint256 j,,) = _project(_held());
        return senior
            ? Math.mulDiv(seniorShares[user], s + VIRTUAL_ASSETS, totalSeniorShares + VIRTUAL_SHARES)
            : Math.mulDiv(juniorShares[user], j + VIRTUAL_ASSETS, totalJuniorShares + VIRTUAL_SHARES);
    }

    /// Shares of one class held by `user`.
    function sharesOf(bool senior, address user) external view returns (uint256) {
        return senior ? seniorShares[user] : juniorShares[user];
    }

    /// Total shares of one class.
    function totalShares(bool senior) external view returns (uint256) {
        return senior ? totalSeniorShares : totalJuniorShares;
    }

    /// Junior value as a share of the total, in basis points, as if sync ran now. Zero when empty.
    function juniorRatioBps() external view returns (uint256) {
        (uint256 s, uint256 j,,) = _project(_held());
        return s + j == 0 ? 0 : j * BPS / (s + j);
    }

    /// Projected class values, share supplies, and the USDG value of the aUSDG held.
    function totals()
        external
        view
        returns (uint256 senior, uint256 junior, uint256 seniorSupply, uint256 juniorSupply, uint256 total)
    {
        total = _held();
        (senior, junior,,) = _project(total);
        seniorSupply = totalSeniorShares;
        juniorSupply = totalJuniorShares;
    }

    // ---------- internal ----------

    function _held() internal view returns (uint256) {
        return vault.convertToAssets(vault.balanceOf(address(this)));
    }

    function _sync() internal {
        vault.accrue();
        uint256 total = _held();
        (uint256 s, uint256 j, uint256 gain, uint256 loss) = _project(total);
        seniorValue = s;
        juniorValue = j;
        lastTotal = total;
        lastSync = uint64(block.timestamp);
        emit Synced(s, j, gain, loss);
    }

    /// Books a change in value without moving lastSync. Used after a withdrawal, in the same block as a sync.
    function _book(uint256 total) internal {
        (uint256 s, uint256 j, uint256 gain, uint256 loss) = _project(total);
        seniorValue = s;
        juniorValue = j;
        lastTotal = total;
        if (gain != 0 || loss != 0) emit Synced(s, j, gain, loss);
    }

    function _project(uint256 total) internal view returns (uint256 s, uint256 j, uint256 gain, uint256 loss) {
        s = seniorValue;
        j = juniorValue;
        uint256 last = lastTotal;
        if (total >= last) {
            gain = total - last;
            uint256 coupon = Math.mulDiv(s, seniorRateWad * (block.timestamp - lastSync), YEAR * WAD);
            uint256 toSenior = Math.min(gain, coupon);
            s += toSenior;
            j += gain - toSenior;
        } else {
            loss = last - total;
            uint256 fromJunior = Math.min(loss, j);
            j -= fromJunior;
            s -= Math.min(loss - fromJunior, s);
        }
    }

    function _mintShares(uint256 credited, uint256 value, uint256 supply) internal pure returns (uint256 shares) {
        shares = Math.mulDiv(credited, supply + VIRTUAL_SHARES, value + VIRTUAL_ASSETS);
        if (shares == 0) revert ZeroShares();
    }

    function _checkFloor() internal view {
        uint256 s = seniorValue;
        uint256 j = juniorValue;
        if (j * BPS < uint256(minJuniorBps) * (s + j)) revert JuniorBelowFloor(j, s, minJuniorBps);
    }
}
