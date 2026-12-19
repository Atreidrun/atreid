// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {LanternRegistry} from "../src/veil/LanternRegistry.sol";

/// docs/13 section 3 step 3. Registers the combined Lantern key and the five member share public keys
/// from deployments/config/<chainId>.lantern.json (public values only; written from the one-time dealer
/// run of apps/lantern/src/genesis.ts). Must run before HandOver: genesis is admin only.
contract LanternGenesis is Script {
    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PK");
        string memory chain = vm.toString(block.chainid);
        string memory d = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/", chain, ".contracts.json"));
        string memory g =
            vm.readFile(string.concat(vm.projectRoot(), "/../deployments/config/", chain, ".lantern.json"));
        LanternRegistry lantern = LanternRegistry(vm.parseJsonAddress(d, ".contracts.LanternRegistry"));
        LanternRegistry.Member[5] memory ms;
        for (uint256 i; i < 5; ++i) {
            string memory p = string.concat(".members[", vm.toString(i), "]");
            ms[i] = LanternRegistry.Member(
                vm.parseJsonAddress(g, string.concat(p, ".account")),
                vm.parseUint(vm.parseJsonString(g, string.concat(p, ".shareX"))),
                vm.parseUint(vm.parseJsonString(g, string.concat(p, ".shareY")))
            );
        }
        uint256 x = vm.parseUint(vm.parseJsonString(g, ".combinedPubX"));
        uint256 y = vm.parseUint(vm.parseJsonString(g, ".combinedPubY"));
        bytes32 evidence = vm.parseJsonBytes32(g, ".dealerDestroyedEvidence");
        vm.startBroadcast(pk);
        lantern.genesis(x, y, ms, evidence);
        vm.stopBroadcast();
        require(lantern.genesisDone(), "genesis");
        console.log("Lantern genesis done");
    }
}
