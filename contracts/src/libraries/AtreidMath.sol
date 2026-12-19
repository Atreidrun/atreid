// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice docs/05. Must agree bit for bit with packages/shared/src/math.ts and packages/circuits/lib/risk.nr.
library AtreidMath {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant RAY = 1e27;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant SECONDS_PER_YEAR = 31_536_000;

    struct Risk {
        uint256 collateralUsd;
        uint256 borrowCapacityUsd;
        uint256 liqCapacityUsd;
        uint256 tensionWad;
        uint256 borrowTensionWad;
        uint256 equityBps;
    }

    function assetValue(uint256 balance, uint256 priceWad, uint8 decimals) internal pure returns (uint256) {
        return Math.mulDiv(balance, priceWad, 10 ** decimals);
    }

    function staleValue(uint256 balance, uint256 lastPriceWad, uint8 decimals, uint256 staleHaircutBps)
        internal
        pure
        returns (uint256)
    {
        if (lastPriceWad == 0) return 0;
        return assetValue(balance, lastPriceWad * (BPS - staleHaircutBps) / BPS, decimals);
    }

    function debtUsd(uint256 debtUsdg, uint256 priceUsdgWad, uint8 decimalsUsdg) internal pure returns (uint256) {
        return Math.mulDiv(debtUsdg, priceUsdgWad, 10 ** decimalsUsdg, Math.Rounding.Ceil);
    }

    function risk(uint256[] memory values, uint256[] memory ltvBps, uint256[] memory ltBps, uint256 debt)
        internal
        pure
        returns (Risk memory r)
    {
        for (uint256 i; i < values.length; ++i) {
            r.collateralUsd += values[i];
            r.borrowCapacityUsd += values[i] * ltvBps[i] / BPS;
            r.liqCapacityUsd += values[i] * ltBps[i] / BPS;
        }
        if (debt != 0) {
            r.tensionWad = r.liqCapacityUsd == 0
                ? type(uint256).max
                : Math.mulDiv(debt, WAD, r.liqCapacityUsd, Math.Rounding.Ceil);
            r.borrowTensionWad = r.borrowCapacityUsd == 0
                ? type(uint256).max
                : Math.mulDiv(debt, WAD, r.borrowCapacityUsd, Math.Rounding.Ceil);
        }
        if (r.collateralUsd != 0 && r.collateralUsd > debt) {
            r.equityBps = (r.collateralUsd - debt) * BPS / r.collateralUsd;
        }
    }

    function thetaProofWad(uint256 epochMoveBps) internal pure returns (uint256) {
        return (BPS - epochMoveBps) * 9_500 * WAD / (BPS * BPS);
    }

    function utilizationWad(uint256 totalDebt, uint256 idle) internal pure returns (uint256) {
        uint256 d = idle + totalDebt;
        return d == 0 ? 0 : totalDebt * WAD / d;
    }

    function baseRateWad(uint256 base, uint256 slope1, uint256 kink, uint256 slope2, uint256 uWad)
        internal
        pure
        returns (uint256)
    {
        if (uWad <= kink) return base + slope1 * uWad / WAD;
        return base + slope1 * kink / WAD + slope2 * (uWad - kink) / WAD;
    }

    function tierRateWad(uint256 baseWad, uint256 premiumBps) internal pure returns (uint256) {
        return baseWad + premiumBps * 1e14;
    }

    function accrueIndexRay(uint256 indexRay, uint256 rateWad, uint256 dt) internal pure returns (uint256) {
        return indexRay * (RAY + rateWad * dt * 1e9 / SECONDS_PER_YEAR) / RAY;
    }

    struct ReelParams {
        uint256 fullCloseTensionWad;
        uint256 dustUsd;
        uint256 closeFactorBps;
        uint256 reelBonusBps;
    }

    struct ReelInput {
        uint256 tensionWad;
        uint256 debtUsdg;
        uint256 debtUsdValue;
        uint256 repayAmount;
        uint256 usdgPriceWad;
        uint8 usdgDecimals;
        uint256 assetPriceWad;
        uint8 assetDecimals;
        uint256 assetBalance;
    }

    function reel(ReelParams memory p, ReelInput memory x) internal pure returns (uint256 repay, uint256 seize) {
        uint256 maxRepay = x.tensionWad >= p.fullCloseTensionWad || x.debtUsdValue <= p.dustUsd
            ? x.debtUsdg
            : x.debtUsdg * p.closeFactorBps / BPS;
        repay = x.repayAmount < maxRepay ? x.repayAmount : maxRepay;
        uint256 repayUsd = Math.mulDiv(repay, x.usdgPriceWad, 10 ** x.usdgDecimals);
        uint256 seizeUsd = repayUsd * (BPS + p.reelBonusBps) / BPS;
        seize = Math.mulDiv(seizeUsd, 10 ** x.assetDecimals, x.assetPriceWad);
        if (seize > x.assetBalance) {
            seize = x.assetBalance;
            uint256 seizeValue = assetValue(seize, x.assetPriceWad, x.assetDecimals);
            uint256 capUsd = Math.mulDiv(seizeValue, BPS, BPS + p.reelBonusBps, Math.Rounding.Ceil);
            repay = Math.mulDiv(capUsd, 10 ** x.usdgDecimals, x.usdgPriceWad, Math.Rounding.Ceil);
        }
    }
}
