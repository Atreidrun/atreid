// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {MockStockToken, MockPriceFeed, MockSwapRouter02} from "./TestnetMocks.sol";

/// Roadmap "More markets" on testnet (decision 2026-12-11). Deploys MOCK_ tokens and MOCK_ feeds for the 21
/// Stock Tokens of the mainnet config that testnet does not have yet, and wires them into the existing MOCK_ router.
/// Same owners as SeedTestnet: tokens and router belong to the deployer, feeds to the keeper.
/// Listing them in RiskEngine and OracleRouter is a timelock action by the admin (ops/scripts/timelock-more-markets.ts
/// prepares the batches); this script never lists anything. Prints lines for deployments/config/46630.json.
/// Refuses any chain but 46630, and refuses to run twice (MOCK_MSFT must not exist in the config yet).
contract TestnetMoreMarkets is Script {
    function run() external {
        require(block.chainid == 46630, "testnet only");
        string memory c = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/config/46630.json"));
        require(!vm.keyExistsJson(c, ".assets[3]"), "more markets already added");
        MockSwapRouter02 router = MockSwapRouter02(vm.parseJsonAddress(c, ".mockRouter"));
        uint256 pk = vm.envUint("DEPLOYER_PK");
        address keeper = vm.envAddress("KEEPER_ADDRESS");
        require(router.owner() == vm.addr(pk), "router owner");
        (string[21] memory tickers, int256[21] memory prices) = list();
        vm.startBroadcast(pk);
        for (uint256 i; i < tickers.length; ++i) {
            MockStockToken t = new MockStockToken(tickers[i], vm.addr(pk));
            MockPriceFeed f = new MockPriceFeed(tickers[i], prices[i], keeper);
            t.setMinter(address(router));
            router.setFeed(address(t), f);
            console.log(string.concat("MOCK_", tickers[i]), address(t), address(f));
        }
        vm.stopBroadcast();
    }

    /// Mainnet config order after NVDA, TSLA and AAPL. Starting prices (8 decimals) are the demo fixture prices.
    function list() public pure returns (string[21] memory t, int256[21] memory p) {
        t = [
            "MSFT",
            "SPY",
            "QQQ",
            "SPCX",
            "TSM",
            "INTC",
            "META",
            "SNDK",
            "AMZN",
            "CRCL",
            "GOOGL",
            "BABA",
            "PLTR",
            "MU",
            "AMD",
            "USO",
            "COIN",
            "GME",
            "MSTR",
            "SLV",
            "ASML"
        ];
        p = [
            int256(512_30e6),
            671_20e6,
            598_45e6,
            139_57e6,
            375_10e6,
            60_87e6,
            644_41e6,
            729_38e6,
            262_03e6,
            47_04e6,
            291_18e6,
            87_89e6,
            184_58e6,
            734_52e6,
            461_33e6,
            144_32e6,
            101_77e6,
            25_65e6,
            77_08e6,
            41_03e6,
            1332_59e6
        ];
    }
}
