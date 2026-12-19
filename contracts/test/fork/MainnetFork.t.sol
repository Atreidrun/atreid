// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {OracleRouter} from "../../src/OracleRouter.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";
import {UniswapV3Adapter, ISwapRouter} from "../../src/adapters/UniswapV3Adapter.sol";
import {Caps} from "../../script/Caps.sol";

/// docs/12 section 4. Runs only with FORK_URL set to a Robinhood Chain mainnet RPC (chain 4663); skipped
/// otherwise. Lists every asset of deployments/config/4663.json the way Configure.s.sol does, then reads
/// the real Chainlink feeds and swaps through the real SwapRouter02 with the adapter, measured against the
/// oracle the way BatchSettler measures it (minOut = oracle out x (1 - maxSlippageBps)).
/// Run it during NYSE regular hours: on weekends and nights the Chainlink feeds keep the last close while the
/// pools keep trading, so assets that move with crypto (COIN, CRCL) can sit outside the limit until the open.
contract MainnetForkTest is Test {
    // ops/scripts/candidates.json, "4663": USDG (docs.robinhood.com) and SwapRouter02 (Uniswap docs).
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    uint256 constant BPS = 10_000;

    struct Asset {
        string ticker;
        address token;
        uint24 fee;
        uint8 decimals;
    }

    bool forked;
    AtreidConfig config;
    MarketCalendar calendar;
    OracleRouter oracle;
    RiskEngine risk;
    UniswapV3Adapter adapter;
    Asset[] list;
    string cfg;

    function setUp() public {
        string memory url = vm.envOr("FORK_URL", string(""));
        if (bytes(url).length == 0) return;
        vm.createSelectFork(url);
        require(block.chainid == 4663, "FORK_URL must be Robinhood Chain mainnet");
        forked = true;

        config = new AtreidConfig(address(this));
        calendar = new MarketCalendar(config);
        oracle = new OracleRouter(config, calendar, USDG);
        risk = new RiskEngine(config, calendar, USDG, Caps.globalParams());
        adapter = new UniswapV3Adapter(ISwapRouter(ROUTER), risk, address(this));

        cfg = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/config/4663.json"));
        for (uint256 i; vm.keyExistsJson(cfg, string.concat(".assets[", vm.toString(i), "]")); ++i) {
            string memory p = string.concat(".assets[", vm.toString(i), "].");
            address token = vm.parseJsonAddress(cfg, string.concat(p, "token"));
            uint24 fee = uint24(vm.parseJsonUint(cfg, string.concat(p, "poolFee")));
            oracle.setFeed(
                token,
                OracleRouter.FeedConfig(
                    vm.parseJsonAddress(cfg, string.concat(p, "feed")),
                    uint8(vm.parseJsonUint(cfg, string.concat(p, "multiplierMode"))),
                    bytes4(vm.parseJsonBytes32(cfg, string.concat(p, "multiplierSelector"))),
                    uint8(vm.parseJsonUint(cfg, string.concat(p, "multiplierDecimals"))),
                    uint32(vm.parseJsonUint(cfg, string.concat(p, "heartbeatOpen"))),
                    uint32(vm.parseJsonUint(cfg, string.concat(p, "heartbeatClosed"))),
                    false
                )
            );
            string memory k = string.concat(p, "class");
            bool crypto =
                vm.keyExistsJson(cfg, k) && keccak256(bytes(vm.parseJsonString(cfg, k))) == keccak256("crypto");
            risk.listAsset(
                token,
                crypto
                    ? Caps.assetParamsFor(Caps.CLASS_CRYPTO, fee)
                    : Caps.assetParams(vm.parseJsonBool(cfg, string.concat(p, "indexEtf")), fee)
            );
            (,, uint8 dec,,,,,,,) = risk.params(token);
            list.push(Asset(vm.parseJsonString(cfg, string.concat(p, "ticker")), token, fee, dec));
        }
    }

    modifier onFork() {
        if (!forked) vm.skip(true);
        _;
    }

    /// The decision in DECISIONS.md (2026-12-01): Chainlink feeds on Robinhood Chain already include the
    /// token multiplier, so no listed asset applies it again.
    function test_noMultiplierApplied() public onFork {
        for (uint256 i; i < list.length; ++i) {
            (, uint8 mode,,,,,) = oracle.feeds(list[i].token);
            assertEq(mode, 0, list[i].ticker);
        }
    }

    function test_listingFillsTheConfig() public onFork {
        assertEq(risk.assetCount(), list.length + 1);
        assertLe(risk.assetCount(), risk.MAX_ASSETS());
    }

    /// Real feed prices: positive, not stale under the closed session heartbeat.
    function test_feedsLiveAndFresh() public onFork {
        for (uint256 i; i < list.length; ++i) {
            (uint256 price, bool stale, uint64 upd) = oracle.getPrice(list[i].token);
            console.log(list[i].ticker, price / 1e16, block.timestamp - upd);
            assertGt(price, 0, list[i].ticker);
            assertFalse(stale, list[i].ticker);
        }
    }

    /// Settlement path for every asset: buy with USDG, then sell what was bought, each leg checked against
    /// the oracle with the same tolerance BatchSettler uses. 100 USDG is the gate: every listed asset must pass.
    function test_roundTripSmall() public onFork {
        assertEq(_roundTrips(100e6), 0, "assets whose settlement swap would fail the oracle slippage check");
    }

    /// 1,000 USDG, a large net residual inside maxBatchNotionalUsd: a depth report, not a gate. An asset outside the
    /// limit here settles small batches but refunds large ones.
    function test_roundTripLargeReport() public onFork {
        _roundTrips(1_000e6);
    }

    function _roundTrips(uint256 usdgIn) internal returns (uint256 failed) {
        (, uint16 maxSlip,,,,,) = risk.g();
        for (uint256 i; i < list.length; ++i) {
            Asset memory a = list[i];
            (uint256 price,,) = oracle.getPrice(a.token);
            deal(USDG, address(this), usdgIn);

            uint256 oracleBuy = usdgIn * 1e12 * (10 ** a.decimals) / price;
            IERC20(USDG).approve(address(adapter), usdgIn);
            uint256 got = adapter.swapExactIn(USDG, a.token, a.fee, usdgIn, 0, address(this));
            bool buyOk = got * BPS >= oracleBuy * (BPS - maxSlip);

            uint256 oracleSell = got * price / (10 ** a.decimals) / 1e12;
            IERC20(a.token).approve(address(adapter), got);
            uint256 back = adapter.swapExactIn(a.token, USDG, a.fee, got, 0, address(this));
            bool sellOk = back * BPS >= oracleSell * (BPS - maxSlip);

            console.log(
                string.concat(
                    a.ticker,
                    " fee ",
                    vm.toString(uint256(a.fee)),
                    " buy vs oracle bps ",
                    vm.toString(_bps(got, oracleBuy)),
                    " sell vs oracle bps ",
                    vm.toString(_bps(back, oracleSell)),
                    buyOk && sellOk ? " ok" : " OUTSIDE SLIPPAGE"
                )
            );
            if (!buyOk || !sellOk) ++failed;
        }
    }

    function _bps(uint256 got, uint256 want) internal pure returns (int256) {
        return (int256(got) - int256(want)) * int256(BPS) / int256(want);
    }
}
