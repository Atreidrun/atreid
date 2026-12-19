// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AtreidConfig} from "./AtreidConfig.sol";
import {CreditRegistry} from "./CreditRegistry.sol";
import {InsuranceFund} from "./InsuranceFund.sol";
import {AtreidMath} from "./libraries/AtreidMath.sol";
import {Errors} from "./libraries/Errors.sol";

/// docs/04 section 6. ERC-4626 lender vault over USDG with per-tier interest indices.
contract AnchorVault is ERC4626, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant RAY = 1e27;
    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;

    struct RateModel {
        uint64 baseWad;
        uint64 slope1Wad;
        uint64 slope2Wad;
        uint64 kinkWad;
    }

    AtreidConfig public immutable config;
    CreditRegistry public immutable registry;
    address public immutable shieldedPool;
    address public immutable insuranceFund;

    RateModel public rate;
    uint16 public reserveFactorBps;
    uint256 public depositCap;
    uint256 public perLenderCap;
    uint256 public reservesAccrued;
    uint64 public lastAccrual;
    uint256[4] public tierIndexRay;
    uint256[4] public tierScaledTotal;
    mapping(uint256 leaseId => uint256) public scaledDebt;
    mapping(uint256 leaseId => uint8) public debtTier;

    event Accrued(uint256 interest, uint256 toReserves, uint256[4] indices);
    event Borrowed(uint256 leaseId, uint256 amount, uint8 tier);
    event Repaid(uint256 leaseId, uint256 amount);
    event TierSynced(uint256 leaseId, uint8 from, uint8 to);
    event WrittenOff(uint256 leaseId, uint256 debt, uint256 coveredByFund, uint256 lenderLoss);
    event ReservesSkimmed(uint256 amount);
    event RateModelSet(RateModel r);
    event ReserveFactorSet(uint16 bps);
    event DepositCapSet(uint256 cap);
    event PerLenderCapSet(uint256 cap);

    struct Init {
        AtreidConfig config;
        CreditRegistry registry;
        address shieldedPool;
        address insuranceFund;
        RateModel rate;
        uint16 reserveFactorBps;
        uint256 depositCap;
        uint256 perLenderCap;
    }

    constructor(IERC20 usdg_, Init memory i) ERC20("Atreid Anchor USDG", "aUSDG") ERC4626(usdg_) {
        config = i.config;
        registry = i.registry;
        shieldedPool = i.shieldedPool;
        insuranceFund = i.insuranceFund;
        _checkRate(i.rate);
        if (i.reserveFactorBps > 3000) revert Errors.InvalidParams();
        rate = i.rate;
        reserveFactorBps = i.reserveFactorBps;
        depositCap = i.depositCap;
        perLenderCap = i.perLenderCap;
        lastAccrual = uint64(block.timestamp);
        for (uint256 t; t < 4; ++t) {
            tierIndexRay[t] = RAY;
        }
    }

    modifier onlyPool() {
        if (msg.sender != shieldedPool) revert Errors.NotPool();
        _;
    }

    modifier onlyAdmin() {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        _;
    }

    // ---------- views ----------

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    function _bal() internal view returns (uint256) {
        return IERC20(asset()).balanceOf(address(this));
    }

    function idle() public view returns (uint256) {
        uint256 b = _bal();
        return b > reservesAccrued ? b - reservesAccrued : 0;
    }

    function utilizationWad() public view returns (uint256) {
        return AtreidMath.utilizationWad(totalDebt(), idle());
    }

    function baseRateWad() public view returns (uint256) {
        RateModel memory r = rate;
        return AtreidMath.baseRateWad(r.baseWad, r.slope1Wad, r.kinkWad, r.slope2Wad, utilizationWad());
    }

    function currentIndex(uint8 t) public view returns (uint256) {
        uint256 dt = block.timestamp - lastAccrual;
        if (dt == 0) return tierIndexRay[t];
        uint256 r = AtreidMath.tierRateWad(baseRateWad(), registry.premiumBps(t));
        return AtreidMath.accrueIndexRay(tierIndexRay[t], r, dt);
    }

    function totalDebt() public view returns (uint256 sum) {
        for (uint8 t; t < 4; ++t) {
            if (tierScaledTotal[t] != 0) sum += Math.mulDiv(tierScaledTotal[t], _viewIndexNoRecursion(t), RAY);
        }
    }

    /// Index projection that uses the stored utilization inputs, so totalDebt() does not recurse.
    function _viewIndexNoRecursion(uint8 t) internal view returns (uint256) {
        uint256 dt = block.timestamp - lastAccrual;
        if (dt == 0) return tierIndexRay[t];
        uint256 storedDebt;
        for (uint8 k; k < 4; ++k) {
            storedDebt += Math.mulDiv(tierScaledTotal[k], tierIndexRay[k], RAY);
        }
        RateModel memory r = rate;
        uint256 base = AtreidMath.baseRateWad(
            r.baseWad, r.slope1Wad, r.kinkWad, r.slope2Wad, AtreidMath.utilizationWad(storedDebt, idle())
        );
        return AtreidMath.accrueIndexRay(tierIndexRay[t], AtreidMath.tierRateWad(base, registry.premiumBps(t)), dt);
    }

    function debtOf(uint256 leaseId) public view returns (uint256) {
        uint256 s = scaledDebt[leaseId];
        if (s == 0) return 0;
        uint8 from = debtTier[leaseId];
        uint8 to = registry.tierOf(leaseId);
        if (to != from) {
            // A tier change not yet synced: project the move exactly as _syncTier will round it, so the
            // debt a prover reads here is the debt the vault charges.
            uint256 d = Math.mulDiv(s, _viewIndexNoRecursion(from), RAY, Math.Rounding.Ceil);
            uint256 iTo = _viewIndexNoRecursion(to);
            return Math.mulDiv(Math.mulDiv(d, RAY, iTo, Math.Rounding.Ceil), iTo, RAY);
        }
        // Debt rounds up once, when scaled debt is written (I10). Reading floors so a fresh borrow reads back exactly.
        return Math.mulDiv(s, _viewIndexNoRecursion(from), RAY);
    }

    function totalAssets() public view override returns (uint256) {
        uint256 gross = _bal() + totalDebt();
        uint256 res = reservesAccrued + _pendingReserves();
        return gross > res ? gross - res : 0;
    }

    function _pendingReserves() internal view returns (uint256) {
        if (block.timestamp == lastAccrual) return 0;
        uint256 before;
        for (uint8 t; t < 4; ++t) {
            before += Math.mulDiv(tierScaledTotal[t], tierIndexRay[t], RAY);
        }
        uint256 nowDebt = totalDebt();
        return nowDebt > before ? (nowDebt - before) * reserveFactorBps / BPS : 0;
    }

    function maxDeposit(address) public view override returns (uint256) {
        if (config.pausedDeposits()) return 0;
        uint256 ta = totalAssets();
        uint256 room = depositCap > ta ? depositCap - ta : 0;
        return perLenderCap < room ? perLenderCap : room;
    }

    function maxMint(address r) public view override returns (uint256) {
        return convertToShares(maxDeposit(r));
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        uint256 a = super.maxWithdraw(owner);
        uint256 i = idle();
        return a < i ? a : i;
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        uint256 s = super.maxRedeem(owner);
        uint256 cap = convertToShares(idle());
        return s < cap ? s : cap;
    }

    // ---------- ERC-4626 entry points: accrue first ----------

    function deposit(uint256 assets, address receiver) public override nonReentrant returns (uint256) {
        accrue();
        return super.deposit(assets, receiver);
    }

    function mint(uint256 shares, address receiver) public override nonReentrant returns (uint256) {
        accrue();
        return super.mint(shares, receiver);
    }

    function withdraw(uint256 assets, address receiver, address owner) public override nonReentrant returns (uint256) {
        accrue();
        return super.withdraw(assets, receiver, owner);
    }

    function redeem(uint256 shares, address receiver, address owner) public override nonReentrant returns (uint256) {
        accrue();
        return super.redeem(shares, receiver, owner);
    }

    // ---------- interest ----------

    function accrue() public {
        uint256 dt = block.timestamp - lastAccrual;
        if (dt == 0) return;
        uint256 base = baseRateWadStored();
        uint256 interest;
        for (uint8 t; t < 4; ++t) {
            uint256 st = tierScaledTotal[t];
            uint256 before = Math.mulDiv(st, tierIndexRay[t], RAY);
            tierIndexRay[t] =
                AtreidMath.accrueIndexRay(tierIndexRay[t], AtreidMath.tierRateWad(base, registry.premiumBps(t)), dt);
            uint256 afterD = Math.mulDiv(st, tierIndexRay[t], RAY);
            interest += afterD - before;
        }
        uint256 toRes = interest * reserveFactorBps / BPS;
        reservesAccrued += toRes;
        lastAccrual = uint64(block.timestamp);
        emit Accrued(interest, toRes, tierIndexRay);
    }

    /// Base rate from stored (not projected) debt, used inside accrue().
    function baseRateWadStored() public view returns (uint256) {
        uint256 storedDebt;
        for (uint8 k; k < 4; ++k) {
            storedDebt += Math.mulDiv(tierScaledTotal[k], tierIndexRay[k], RAY);
        }
        RateModel memory r = rate;
        return AtreidMath.baseRateWad(
            r.baseWad, r.slope1Wad, r.kinkWad, r.slope2Wad, AtreidMath.utilizationWad(storedDebt, idle())
        );
    }

    // ---------- pool-only ----------

    function borrow(uint256 leaseId, uint256 amount) external onlyPool nonReentrant {
        if (config.pausedNewBorrows()) revert Errors.Paused(1);
        accrue();
        _syncTier(leaseId);
        uint256 i = idle();
        if (amount > i) revert Errors.InsufficientLiquidity(i);
        uint8 t = debtTier[leaseId];
        uint256 newDebt = _debtStored(leaseId) + amount;
        uint256 line = registry.creditLine(leaseId);
        if (newDebt > line) revert Errors.CreditLineExceeded(newDebt, line);
        // Debt rounds up (I10).
        uint256 scaled = Math.mulDiv(amount, RAY, tierIndexRay[t], Math.Rounding.Ceil);
        scaledDebt[leaseId] += scaled;
        tierScaledTotal[t] += scaled;
        IERC20(asset()).safeTransfer(shieldedPool, amount);
        emit Borrowed(leaseId, amount, t);
    }

    function repay(uint256 leaseId, uint256 amount) external onlyPool nonReentrant returns (uint256 repaid) {
        accrue();
        _syncTier(leaseId);
        uint8 t = debtTier[leaseId];
        uint256 debt = _debtStored(leaseId);
        repaid = amount < debt ? amount : debt;
        if (repaid == 0) return 0;
        uint256 scaled =
            repaid == debt ? scaledDebt[leaseId] : Math.mulDiv(repaid, RAY, tierIndexRay[t], Math.Rounding.Floor);
        scaledDebt[leaseId] -= scaled;
        tierScaledTotal[t] -= scaled;
        IERC20(asset()).safeTransferFrom(shieldedPool, address(this), repaid);
        emit Repaid(leaseId, repaid);
    }

    function writeOff(uint256 leaseId) external onlyPool nonReentrant {
        accrue();
        uint256 debt = _debtStored(leaseId);
        if (debt == 0) revert Errors.NotBadDebt();
        uint8 t = debtTier[leaseId];
        tierScaledTotal[t] -= scaledDebt[leaseId];
        scaledDebt[leaseId] = 0;
        uint256 fundBal = IERC20(asset()).balanceOf(insuranceFund);
        uint256 covered = InsuranceFund(insuranceFund).cover(debt < fundBal ? debt : fundBal);
        emit WrittenOff(leaseId, debt, covered, debt - covered);
    }

    function syncTier(uint256 leaseId) external nonReentrant {
        accrue();
        _syncTier(leaseId);
    }

    function skimReserves() external nonReentrant {
        accrue();
        uint256 b = _bal();
        uint256 amt = reservesAccrued < b ? reservesAccrued : b;
        reservesAccrued -= amt;
        if (amt != 0) IERC20(asset()).safeTransfer(insuranceFund, amt);
        emit ReservesSkimmed(amt);
    }

    function _debtStored(uint256 leaseId) internal view returns (uint256) {
        uint256 s = scaledDebt[leaseId];
        return s == 0 ? 0 : Math.mulDiv(s, tierIndexRay[debtTier[leaseId]], RAY);
    }

    function _syncTier(uint256 leaseId) internal {
        uint8 from = debtTier[leaseId];
        uint8 to = registry.tierOf(leaseId);
        if (from == to) return;
        uint256 s = scaledDebt[leaseId];
        if (s != 0) {
            uint256 debt = Math.mulDiv(s, tierIndexRay[from], RAY, Math.Rounding.Ceil);
            uint256 ns = Math.mulDiv(debt, RAY, tierIndexRay[to], Math.Rounding.Ceil);
            tierScaledTotal[from] -= s;
            tierScaledTotal[to] += ns;
            scaledDebt[leaseId] = ns;
        }
        debtTier[leaseId] = to;
        emit TierSynced(leaseId, from, to);
    }

    // ---------- admin ----------

    function setRateModel(RateModel calldata r) external onlyAdmin {
        accrue();
        _checkRate(r);
        rate = r;
        emit RateModelSet(r);
    }

    function setReserveFactor(uint16 bps) external onlyAdmin {
        if (bps > 3000) revert Errors.InvalidParams();
        accrue();
        reserveFactorBps = bps;
        emit ReserveFactorSet(bps);
    }

    function setDepositCap(uint256 cap) external onlyAdmin {
        depositCap = cap;
        emit DepositCapSet(cap);
    }

    function setPerLenderCap(uint256 cap) external onlyAdmin {
        perLenderCap = cap;
        emit PerLenderCapSet(cap);
    }

    function _checkRate(RateModel memory r) internal pure {
        if (r.kinkWad > 0.95e18 || r.kinkWad == 0) revert Errors.InvalidParams();
        uint256 maxRate = uint256(r.baseWad) + uint256(r.slope1Wad) * r.kinkWad / WAD + uint256(r.slope2Wad)
            * (WAD - r.kinkWad) / WAD;
        if (maxRate > 2e18) revert Errors.InvalidParams();
    }
}
