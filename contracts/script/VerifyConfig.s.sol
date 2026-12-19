// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {RiskEngine} from "../src/RiskEngine.sol";
import {AnchorVault} from "../src/AnchorVault.sol";
import {CreditRegistry} from "../src/CreditRegistry.sol";
import {PriceEpochs} from "../src/veil/PriceEpochs.sol";
import {BatchSettler} from "../src/veil/BatchSettler.sol";
import {Caps} from "./Caps.sol";
import {ConfigChecks} from "./ConfigChecks.sol";

/// R7 and docs/13 section 6. Reverts if any deployed value is above its cap. Read only.
contract VerifyConfig is Script {
    function run() external view {
        string memory d = vm.readFile(
            string.concat(vm.projectRoot(), "/../deployments/", vm.toString(block.chainid), ".contracts.json")
        );
        RiskEngine risk = RiskEngine(vm.parseJsonAddress(d, ".contracts.RiskEngine"));
        AnchorVault vault = AnchorVault(vm.parseJsonAddress(d, ".contracts.AnchorVault"));
        CreditRegistry credit = CreditRegistry(vm.parseJsonAddress(d, ".contracts.CreditRegistry"));
        PriceEpochs epochs = PriceEpochs(vm.parseJsonAddress(d, ".contracts.PriceEpochs"));
        BatchSettler settler = BatchSettler(vm.parseJsonAddress(d, ".contracts.BatchSettler"));

        require(vault.depositCap() <= Caps.DEPOSIT_CAP_USDG, "deposit cap");
        require(vault.perLenderCap() <= Caps.PER_LENDER_CAP_USDG, "per lender cap");
        require(epochs.epochMoveBps() == Caps.EPOCH_MOVE_BPS, "epoch move");
        require(settler.batchSeconds() == Caps.BATCH_SECONDS, "batch seconds");
        require(settler.maxBatchNotionalUsd() <= Caps.MAX_BATCH_NOTIONAL_USD, "batch cap");
        if (block.chainid == 4663) {
            require(credit.maxReachableTier() <= Caps.MAX_REACHABLE_TIER_MAINNET, "max tier");
            for (uint8 t = 1; t < 4; ++t) {
                (uint128 line,) = credit.tiers(t);
                require(line <= Caps.MAX_BORROW_PER_LEASE_USDG, "credit line");
            }
        }
        ConfigChecks.checkAssets(risk);
        console.log("VerifyConfig: pass");
    }
}
