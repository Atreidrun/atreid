// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {OracleRouter} from "../src/OracleRouter.sol";
import {CreditRegistry} from "../src/CreditRegistry.sol";
import {RiskEngine} from "../src/RiskEngine.sol";
import {Caps} from "./Caps.sol";

/// docs/13 section 3 step 5. Lists verified assets and sets tiers.
/// Reads deployments/<chainId>.contracts.json and deployments/config/<chainId>.json:
/// { "assets": [ { "ticker", "token", "feed", "indexEtf", "poolFee", "heartbeatOpen", "heartbeatClosed",
///                 "multiplierMode", "multiplierSelector" (32 byte hex, first 4 bytes used), "multiplierDecimals",
///                 optional "class": "crypto" for a 24/7 asset (docs/05 section 6.2) } ] }
/// Only assets that passed verify-chain-facts may be in that file (R1).
contract Configure is Script {
    /// The docs/05 section 6.2 profile for one config entry: "class": "crypto", else indexEtf picks ETF or stock.
    function assetClass(string memory c, string memory p) internal view returns (uint8) {
        string memory k = string.concat(p, "class");
        if (vm.keyExistsJson(c, k) && keccak256(bytes(vm.parseJsonString(c, k))) == keccak256("crypto")) {
            return Caps.CLASS_CRYPTO;
        }
        return vm.parseJsonBool(c, string.concat(p, "indexEtf")) ? Caps.CLASS_ETF : Caps.CLASS_STOCK;
    }

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PK");
        string memory root = vm.projectRoot();
        string memory chain = vm.toString(block.chainid);
        string memory d = vm.readFile(string.concat(root, "/../deployments/", chain, ".contracts.json"));
        string memory c = vm.readFile(string.concat(root, "/../deployments/config/", chain, ".json"));
        OracleRouter oracle = OracleRouter(vm.parseJsonAddress(d, ".contracts.OracleRouter"));
        RiskEngine risk = RiskEngine(vm.parseJsonAddress(d, ".contracts.RiskEngine"));
        CreditRegistry credit = CreditRegistry(vm.parseJsonAddress(d, ".contracts.CreditRegistry"));
        uint256 n;
        while (vm.keyExistsJson(c, string.concat(".assets[", vm.toString(n), "]"))) ++n;
        bool mainnet = block.chainid == 4663;

        vm.startBroadcast(pk);
        // USDG has no feed unless the config gives one: valued at 1.0 (docs/05 section 1).
        // Each field is read with its own type: forge sorts JSON keys, so decoding into a struct is fragile.
        for (uint256 i; i < n; ++i) {
            string memory p = string.concat(".assets[", vm.toString(i), "].");
            address token = vm.parseJsonAddress(c, string.concat(p, "token"));
            oracle.setFeed(
                token,
                OracleRouter.FeedConfig(
                    vm.parseJsonAddress(c, string.concat(p, "feed")),
                    uint8(vm.parseJsonUint(c, string.concat(p, "multiplierMode"))),
                    bytes4(vm.parseJsonBytes32(c, string.concat(p, "multiplierSelector"))),
                    uint8(vm.parseJsonUint(c, string.concat(p, "multiplierDecimals"))),
                    uint32(vm.parseJsonUint(c, string.concat(p, "heartbeatOpen"))),
                    uint32(vm.parseJsonUint(c, string.concat(p, "heartbeatClosed"))),
                    false
                )
            );
            risk.listAsset(
                token, Caps.assetParamsFor(assetClass(c, p), uint24(vm.parseJsonUint(c, string.concat(p, "poolFee"))))
            );
        }
        if (mainnet) {
            // Beta: one reachable tier with the 500 USDG per Lease cap (docs/18 section 13).
            credit.setTier(1, CreditRegistry.TierConfig(Caps.MAX_BORROW_PER_LEASE_USDG, 400));
            credit.setMaxReachableTier(Caps.MAX_REACHABLE_TIER_MAINNET);
        } else {
            credit.setTier(1, CreditRegistry.TierConfig(1_000e6, 400));
            credit.setTier(2, CreditRegistry.TierConfig(5_000e6, 250));
            credit.setTier(3, CreditRegistry.TierConfig(25_000e6, 150));
            credit.setMaxReachableTier(3);
        }
        vm.stopBroadcast();
    }
}
