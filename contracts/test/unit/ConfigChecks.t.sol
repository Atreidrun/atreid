// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";
import {Caps} from "../../script/Caps.sol";
import {ConfigChecks} from "../../script/ConfigChecks.sol";
import {MockERC20} from "../mocks/Mocks.sol";

contract ConfigChecksHarness {
    function check(RiskEngine risk) external view {
        ConfigChecks.checkAssets(risk);
    }
}

/// VerifyConfig's asset checks against a mainnet sized listing (USDG plus 24 Stock Tokens). The old check
/// allowed at most 7 assets and failed every mainnet run once the config had 24 (found on a mainnet fork
/// rehearsal on 2026-12-12).
contract ConfigChecksTest is Base {
    ConfigChecksHarness h;

    function setUp() public override {
        super.setUp();
        h = new ConfigChecksHarness();
    }

    function _list(uint256 count) internal {
        vm.startPrank(admin);
        for (uint256 i; i < count; ++i) {
            MockERC20 t = new MockERC20("MOCK", "MOCK", 18);
            // SPY and QQQ are index ETFs in the mainnet config; the rest are single stocks.
            risk.listAsset(address(t), Caps.assetParams(i == 4 || i == 5, i % 2 == 0 ? 3000 : 10000));
        }
        vm.stopPrank();
    }

    function test_mainnetSizedListingPasses() public {
        _list(24);
        assertEq(risk.assetCount(), 25);
        h.check(risk);
    }

    function test_fullSlotsPass() public {
        _list(risk.MAX_ASSETS() - risk.assetCount());
        assertEq(risk.assetCount(), risk.MAX_ASSETS());
        h.check(risk);
    }

    function test_exposureAboveCapFails() public {
        _list(3);
        RiskEngine.AssetParams memory p = Caps.assetParams(false, 3000);
        p.maxExposureUsd = Caps.MAX_EXPOSURE_USD + 1;
        MockERC20 t = new MockERC20("MOCK", "MOCK", 18);
        vm.prank(admin);
        risk.listAsset(address(t), p);
        vm.expectRevert(bytes("exposure cap"));
        h.check(risk);
    }

    function test_looserLtvFails() public {
        RiskEngine.AssetParams memory p = Caps.assetParams(false, 3000);
        p.ltvOpenBps += 100;
        MockERC20 t = new MockERC20("MOCK", "MOCK", 18);
        vm.prank(admin);
        risk.listAsset(address(t), p);
        vm.expectRevert(bytes("asset params"));
        h.check(risk);
    }

    function test_mixedProfileFails() public {
        // Index ETF limits with a single stock bonus is neither profile.
        RiskEngine.AssetParams memory p = Caps.assetParams(true, 3000);
        p.reelBonusBps = Caps.assetParams(false, 3000).reelBonusBps;
        MockERC20 t = new MockERC20("MOCK", "MOCK", 18);
        vm.prank(admin);
        risk.listAsset(address(t), p);
        vm.expectRevert(bytes("asset params"));
        h.check(risk);
    }

    /// The 24/7 crypto profile (docs/05 section 6.2): RiskEngine accepts it, 8 decimal tokens included, and
    /// VerifyConfig recognises it next to stocks and ETFs.
    function test_cryptoProfileListsAndPasses() public {
        _list(20);
        vm.startPrank(admin);
        MockERC20 weth = new MockERC20("MOCK_WETH", "MOCK_WETH", 18);
        MockERC20 cbbtc = new MockERC20("MOCK_cbBTC", "MOCK_cbBTC", 8);
        risk.listAsset(address(weth), Caps.assetParamsFor(Caps.CLASS_CRYPTO, 100));
        risk.listAsset(address(cbbtc), Caps.assetParamsFor(Caps.CLASS_CRYPTO, 500));
        vm.stopPrank();
        h.check(risk);
        (,, uint8 dec, uint16 ltvOpen, uint16 ltvClosed, uint16 ltOpen, uint16 ltClosed,,, uint128 maxExp) =
            risk.params(address(cbbtc));
        assertEq(dec, 8);
        assertEq(ltvOpen, ltvClosed, "same limit in every session");
        assertEq(ltOpen, ltClosed, "same threshold in every session");
        assertLt(ltOpen, Caps.assetParams(false, 500).ltOpenBps, "below a single stock while open");
        assertEq(maxExp, Caps.MAX_EXPOSURE_CRYPTO_USD);
        assertLe(maxExp, Caps.MAX_EXPOSURE_USD, "inside the docs/18 cap");
    }

    function test_cryptoProfileSessionLimitsDoNotMove() public {
        vm.startPrank(admin);
        MockERC20 weth = new MockERC20("MOCK_WETH", "MOCK_WETH", 18);
        risk.listAsset(address(weth), Caps.assetParamsFor(Caps.CLASS_CRYPTO, 100));
        vm.stopPrank();
        (,, uint8 slotDec,,,,,,,) = risk.params(address(weth));
        assertEq(slotDec, 18);
        (, uint8 slot,,,,,,,,) = risk.params(address(weth));
        // Open, closed after grace: the same action and liquidation limits for the crypto slot.
        (uint16[32] memory a1, uint16[32] memory l1, uint16[32] memory q1) = risk.currentSessionParams();
        vm.warp(block.timestamp + 3 days);
        (uint16[32] memory a2, uint16[32] memory l2, uint16[32] memory q2) = risk.currentSessionParams();
        assertEq(a1[slot], a2[slot]);
        assertEq(l1[slot], l2[slot]);
        assertEq(q1[slot], q2[slot]);
    }

    function test_cryptoProfileWithStockExposureFails() public {
        RiskEngine.AssetParams memory p = Caps.assetParamsFor(Caps.CLASS_CRYPTO, 100);
        p.maxExposureUsd = Caps.MAX_EXPOSURE_USD; // a stock's cap on a crypto profile is looser than docs/05 allows
        MockERC20 t = new MockERC20("MOCK", "MOCK", 18);
        vm.prank(admin);
        risk.listAsset(address(t), p);
        vm.expectRevert(bytes("asset params"));
        h.check(risk);
    }
}
