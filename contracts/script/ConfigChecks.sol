// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {RiskEngine} from "../src/RiskEngine.sol";
import {Caps} from "./Caps.sol";

/// Asset checks used by VerifyConfig (R7, docs/13 section 6), kept apart so tests can run them.
library ConfigChecks {
    /// Every listed asset after USDG (slot 0): the count fits the slots the circuits know, and the risk
    /// parameters are exactly one of the three docs/05 section 6.2 profiles (single stock, index ETF, crypto), so
    /// no listing is looser than the caps. The pool fee is free: it only picks the Uniswap pool.
    function checkAssets(RiskEngine risk) internal view {
        uint256 n = risk.assetCount();
        require(n <= risk.MAX_ASSETS(), "too many assets");
        for (uint256 i = 1; i < n; ++i) {
            (
                ,,,
                uint16 ltvOpen,
                uint16 ltvClosed,
                uint16 ltOpen,
                uint16 ltClosed,
                uint16 bonus,
                uint24 fee,
                uint128 maxExp
            ) = risk.params(risk.assets(i));
            require(maxExp <= Caps.MAX_EXPOSURE_USD, "exposure cap");
            RiskEngine.AssetParams memory s = Caps.assetParams(false, fee);
            RiskEngine.AssetParams memory e = Caps.assetParams(true, fee);
            RiskEngine.AssetParams memory k = Caps.assetParamsFor(Caps.CLASS_CRYPTO, fee);
            bool stock = ltvOpen == s.ltvOpenBps && ltvClosed == s.ltvClosedBps && ltOpen == s.ltOpenBps
                && ltClosed == s.ltClosedBps && bonus == s.reelBonusBps;
            bool etf = ltvOpen == e.ltvOpenBps && ltvClosed == e.ltvClosedBps && ltOpen == e.ltOpenBps
                && ltClosed == e.ltClosedBps && bonus == e.reelBonusBps;
            bool crypto = ltvOpen == k.ltvOpenBps && ltvClosed == k.ltvClosedBps && ltOpen == k.ltOpenBps
                && ltClosed == k.ltClosedBps && bonus == k.reelBonusBps && maxExp <= k.maxExposureUsd;
            require(stock || etf || crypto, "asset params");
        }
    }
}
