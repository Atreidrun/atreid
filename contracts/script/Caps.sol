// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {RiskEngine} from "../src/RiskEngine.sol";
import {AnchorVault} from "../src/AnchorVault.sol";

/// docs/05 section 6 and docs/18 section 13. Only the timelock can raise these (R7).
/// VerifyConfig checks the deployed values against this file.
library Caps {
    uint16 internal constant EPOCH_MOVE_BPS = 300;
    uint64 internal constant BATCH_SECONDS = 60;
    uint128 internal constant MAX_BATCH_NOTIONAL_USD = 5_000e18;
    uint256 internal constant DEPOSIT_CAP_USDG = 10_000e6;
    uint256 internal constant PER_LENDER_CAP_USDG = 2_500e6;
    uint128 internal constant MAX_BORROW_PER_LEASE_USDG = 500e6;
    uint128 internal constant MAX_EXPOSURE_USD = 2_500e18;
    uint8 internal constant MAX_REACHABLE_TIER_MAINNET = 1; // Taut
    uint16 internal constant RESERVE_FACTOR_BPS = 1000;
    uint64 internal constant MAINNET_MIN_DELAY = 48 hours;
    uint64 internal constant TESTNET_MIN_DELAY = 300;

    function globalParams() internal pure returns (RiskEngine.GlobalParams memory) {
        return RiskEngine.GlobalParams({
            minEquityBps: 3000,
            maxSlippageBps: 100,
            closeFactorBps: 5000,
            fullCloseTensionWad: 1.05e18,
            dustUsd: 10e18,
            liquidationGraceSeconds: 7200,
            staleHaircutBps: 2000
        });
    }

    function rateModel() internal pure returns (AnchorVault.RateModel memory) {
        return AnchorVault.RateModel({baseWad: 0.02e18, slope1Wad: 0.08e18, slope2Wad: 1e18, kinkWad: 0.8e18});
    }

    /// Single stocks and index ETFs (SPY, QQQ) per docs/05 section 6.2.
    /// docs/05 section 6.2 profiles: 0 single stock, 1 index ETF, 2 crypto that trades 24/7 (same limits open and
    /// closed, lower than a stock's open limits, a larger reel bonus for thinner weekend liquidity).
    uint8 internal constant CLASS_STOCK = 0;
    uint8 internal constant CLASS_ETF = 1;
    uint8 internal constant CLASS_CRYPTO = 2;
    uint128 internal constant MAX_EXPOSURE_CRYPTO_USD = 1_000e18;

    function assetParamsFor(uint8 klass, uint24 poolFee) internal pure returns (RiskEngine.AssetParams memory p) {
        if (klass != CLASS_CRYPTO) return assetParams(klass == CLASS_ETF, poolFee);
        p.enabled = true;
        p.ltvOpenBps = 3500;
        p.ltvClosedBps = 3500;
        p.ltOpenBps = 5000;
        p.ltClosedBps = 5000;
        p.reelBonusBps = 1000;
        p.poolFee = poolFee;
        p.maxExposureUsd = MAX_EXPOSURE_CRYPTO_USD;
    }

    function assetParams(bool indexEtf, uint24 poolFee) internal pure returns (RiskEngine.AssetParams memory p) {
        p.enabled = true;
        p.ltvOpenBps = indexEtf ? 6000 : 5000;
        p.ltvClosedBps = indexEtf ? 4500 : 3500;
        p.ltOpenBps = indexEtf ? 7500 : 6500;
        p.ltClosedBps = indexEtf ? 6000 : 5000;
        p.reelBonusBps = indexEtf ? 500 : 800;
        p.poolFee = poolFee;
        p.maxExposureUsd = MAX_EXPOSURE_USD;
    }
}
