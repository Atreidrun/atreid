// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {RiskEngine} from "../RiskEngine.sol";
import {OracleRouter} from "../OracleRouter.sol";
import {UniswapV3Adapter} from "../adapters/UniswapV3Adapter.sol";
import {Errors} from "../libraries/Errors.sol";

interface IPoolRelease {
    function releaseToSettler(address token, uint256 amount) external;
}

/// docs/18 section 8. Collects trades per 60 second batch, nets buys and sells per USDG pair
/// at the oracle price, swaps only the residual, and stores a clearing rate per direction.
contract BatchSettler is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;

    struct Flow {
        uint128 usdgIn; // buys: USDG in, asset out
        uint128 assetIn; // sells: asset in, USDG out
        uint128 reqBuyWad; // highest minOut / amountIn among buys (asset raw per USDG raw, WAD, rounded up)
        uint128 reqSellWad; // highest minOut / amountIn among sells
        uint128 notionalUsd;
        uint32 trades;
    }

    struct Result {
        bool settled;
        bool failed; // every trade of this asset in this batch is refunded
        uint128 buyClearingWad; // asset raw out per USDG raw in
        uint128 sellClearingWad; // USDG raw out per asset raw in
    }

    RiskEngine public immutable risk;
    OracleRouter public immutable oracle;
    UniswapV3Adapter public immutable adapter;
    address public immutable pool;
    address public immutable usdg;
    uint64 public immutable batchSeconds;
    uint128 public immutable maxBatchNotionalUsd;

    mapping(uint64 batchId => mapping(uint8 slot => Flow)) public flows;
    mapping(uint64 batchId => mapping(uint8 slot => Result)) public results;
    mapping(uint64 batchId => bool) public batchSettled;

    event TradeRecorded(uint64 indexed batchId, uint8 slot, bool buy, uint256 amountIn, uint256 minOut);
    event AssetSettled(
        uint64 indexed batchId,
        uint8 slot,
        uint32 trades,
        uint256 usdgIn,
        uint256 assetIn,
        uint256 swappedIn,
        uint256 swappedOut,
        uint256 buyClearingWad,
        uint256 sellClearingWad
    );
    event AssetFailed(uint64 indexed batchId, uint8 slot, uint32 trades);
    event BatchSettled(uint64 indexed batchId);

    constructor(
        RiskEngine risk_,
        OracleRouter oracle_,
        UniswapV3Adapter adapter_,
        address pool_,
        uint64 batchSeconds_,
        uint128 maxBatchNotionalUsd_
    ) {
        if (batchSeconds_ == 0) revert Errors.InvalidParams();
        risk = risk_;
        oracle = oracle_;
        adapter = adapter_;
        pool = pool_;
        usdg = risk_.usdg();
        batchSeconds = batchSeconds_;
        maxBatchNotionalUsd = maxBatchNotionalUsd_;
    }

    function currentBatch() public view returns (uint64) {
        return uint64(block.timestamp / batchSeconds);
    }

    function result(uint64 batchId, uint8 slot) external view returns (Result memory) {
        return results[batchId][slot];
    }

    /// Pool only, inside `trade`. One side must be USDG (slot 0).
    function record(uint64 batchId, uint8 slotIn, uint8 slotOut, uint256 amountIn, uint256 minOut) external {
        if (msg.sender != pool) revert Errors.NotPool();
        if (batchId != currentBatch()) revert Errors.BatchClosed(batchId);
        bool buy = slotIn == 0;
        uint8 slot = buy ? slotOut : slotIn;
        if (slot == 0 || (slotIn != 0 && slotOut != 0)) revert Errors.InvalidParams();

        Flow storage f = flows[batchId][slot];
        uint256 req = Math.mulDiv(minOut, WAD, amountIn, Math.Rounding.Ceil);
        uint256 usd;
        if (buy) {
            f.usdgIn += uint128(amountIn);
            if (req > f.reqBuyWad) f.reqBuyWad = uint128(req);
            usd = _usdgUsd(amountIn);
        } else {
            f.assetIn += uint128(amountIn);
            if (req > f.reqSellWad) f.reqSellWad = uint128(req);
            usd = _assetUsd(slot, amountIn);
        }
        f.notionalUsd += uint128(usd);
        if (f.notionalUsd > maxBatchNotionalUsd) revert Errors.BatchCapExceeded();
        f.trades += 1;
        emit TradeRecorded(batchId, slot, buy, amountIn, minOut);
    }

    /// Anyone, once the batch window has passed.
    function settle(uint64 batchId) external nonReentrant {
        if (batchId >= currentBatch()) revert Errors.BatchOpen(batchId);
        if (batchSettled[batchId]) revert Errors.BatchClosed(batchId);
        batchSettled[batchId] = true;
        uint256 n = risk.assetCount();
        for (uint8 slot = 1; slot < n; ++slot) {
            Flow memory f = flows[batchId][slot];
            if (f.trades == 0) continue;
            _settleAsset(batchId, slot, f);
        }
        emit BatchSettled(batchId);
    }

    function _settleAsset(uint64 batchId, uint8 slot, Flow memory f) internal {
        Result storage r = results[batchId][slot];
        r.settled = true;
        address asset = risk.assets(slot);
        (uint256 price, bool stale,) = oracle.getPrice(asset);
        (,, uint8 dec,,,,,,,) = risk.params(asset);
        if (stale || price == 0) return _fail(batchId, slot, f);

        uint256 uUsd = _usdgUsd(f.usdgIn);
        uint256 aUsd = Math.mulDiv(f.assetIn, price, 10 ** dec);
        (, uint16 maxSlip,,,,,) = risk.g();
        uint256 swappedIn;
        uint256 swappedOut;

        if (uUsd >= aUsd) {
            // Net buy. Sellers are matched at the oracle price; the USDG left over buys the asset.
            uint256 matchedUsdg = _usdFromUsdg(aUsd);
            if (matchedUsdg > f.usdgIn) matchedUsdg = f.usdgIn;
            uint256 residual = f.usdgIn - matchedUsdg;
            if (f.assetIn != 0) r.sellClearingWad = uint128(Math.mulDiv(matchedUsdg, WAD, f.assetIn));
            if (f.assetIn != 0 && r.sellClearingWad < f.reqSellWad) return _fail(batchId, slot, f);
            uint256 x;
            if (residual != 0) {
                uint256 oracleOut = Math.mulDiv(_usdgUsd(residual), 10 ** dec, price);
                uint256 minOut = oracleOut * (BPS - maxSlip) / BPS;
                uint256 needTotal = Math.mulDiv(f.reqBuyWad, f.usdgIn, WAD, Math.Rounding.Ceil);
                if (needTotal > f.assetIn && needTotal - f.assetIn > minOut) minOut = needTotal - f.assetIn;
                (bool ok, uint256 out) = _swap(usdg, asset, slot, residual, minOut);
                if (!ok) return _fail(batchId, slot, f);
                (x, swappedIn, swappedOut) = (out, residual, out);
            }
            r.buyClearingWad = uint128(Math.mulDiv(uint256(f.assetIn) + x, WAD, f.usdgIn));
        } else {
            // Net sell. Buyers are matched at the oracle price; the asset left over is sold for USDG.
            uint256 matchedAsset = Math.mulDiv(uUsd, 10 ** dec, price);
            if (matchedAsset > f.assetIn) matchedAsset = f.assetIn;
            uint256 residual = f.assetIn - matchedAsset;
            if (f.usdgIn != 0) r.buyClearingWad = uint128(Math.mulDiv(matchedAsset, WAD, f.usdgIn));
            if (f.usdgIn != 0 && r.buyClearingWad < f.reqBuyWad) return _fail(batchId, slot, f);
            uint256 y;
            if (residual != 0) {
                uint256 oracleOut = _usdFromUsdg(Math.mulDiv(residual, price, 10 ** dec));
                uint256 minOut = oracleOut * (BPS - maxSlip) / BPS;
                uint256 needTotal = Math.mulDiv(f.reqSellWad, f.assetIn, WAD, Math.Rounding.Ceil);
                if (needTotal > f.usdgIn && needTotal - f.usdgIn > minOut) minOut = needTotal - f.usdgIn;
                (bool ok, uint256 out) = _swap(asset, usdg, slot, residual, minOut);
                if (!ok) return _fail(batchId, slot, f);
                (y, swappedIn, swappedOut) = (out, residual, out);
            }
            r.sellClearingWad = uint128(Math.mulDiv(uint256(f.usdgIn) + y, WAD, f.assetIn));
        }
        emit AssetSettled(
            batchId, slot, f.trades, f.usdgIn, f.assetIn, swappedIn, swappedOut, r.buyClearingWad, r.sellClearingWad
        );
    }

    function _swap(address tokenIn, address tokenOut, uint8 slot, uint256 amountIn, uint256 minOut)
        internal
        returns (bool ok, uint256 out)
    {
        (,,,,,,,, uint24 fee,) = risk.params(risk.assets(slot));
        IPoolRelease(pool).releaseToSettler(tokenIn, amountIn);
        IERC20(tokenIn).forceApprove(address(adapter), amountIn);
        try adapter.swapExactIn(tokenIn, tokenOut, fee, amountIn, minOut, pool) returns (uint256 o) {
            (ok, out) = (true, o);
        } catch {
            ok = false;
        }
        IERC20(tokenIn).forceApprove(address(adapter), 0);
        // On failure (or any dust), everything goes back to the pool. The settler never keeps tokens.
        uint256 left = IERC20(tokenIn).balanceOf(address(this));
        if (left != 0) IERC20(tokenIn).safeTransfer(pool, left);
    }

    function _fail(uint64 batchId, uint8 slot, Flow memory f) internal {
        results[batchId][slot].failed = true;
        emit AssetFailed(batchId, slot, f.trades);
    }

    function _usdgUsd(uint256 amt) internal view returns (uint256) {
        (,, uint8 d,,,,,,,) = risk.params(usdg);
        return Math.mulDiv(amt, WAD, 10 ** d);
    }

    function _usdFromUsdg(uint256 usd) internal view returns (uint256) {
        (,, uint8 d,,,,,,,) = risk.params(usdg);
        return Math.mulDiv(usd, 10 ** d, WAD);
    }

    function _assetUsd(uint8 slot, uint256 amt) internal view returns (uint256) {
        address a = risk.assets(slot);
        (uint256 p, bool stale,) = oracle.getPrice(a);
        if (stale) revert Errors.StalePrice(a);
        (,, uint8 d,,,,,,,) = risk.params(a);
        return Math.mulDiv(amt, p, 10 ** d);
    }
}
