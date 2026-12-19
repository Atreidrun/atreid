// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {AtreidConfig} from "../src/AtreidConfig.sol";
import {Caps} from "./Caps.sol";

/// R3 and docs/13 section 3 step 6. Admin to a TimelockController (proposer and executor =
/// ATREID_ADMIN_ADDRESS, no timelock admin), guardian to ATREID_GUARDIAN_ADDRESS, calendar and keeper
/// roles to KEEPER_ADDRESS, then the deployer renounces every role.
contract HandOver is Script {
    function run() external returns (address timelock) {
        uint256 pk = vm.envUint("DEPLOYER_PK");
        address deployer = vm.addr(pk);
        address admin = vm.envAddress("ATREID_ADMIN_ADDRESS");
        address guardian = vm.envAddress("ATREID_GUARDIAN_ADDRESS");
        address keeper = vm.envAddress("KEEPER_ADDRESS");
        require(admin != address(0) && guardian != address(0) && keeper != address(0), "missing address");
        require(admin != deployer && guardian != deployer, "owner address equals deployer");
        uint256 delay = block.chainid == 4663 ? Caps.MAINNET_MIN_DELAY : Caps.TESTNET_MIN_DELAY;

        string memory d = vm.readFile(
            string.concat(vm.projectRoot(), "/../deployments/", vm.toString(block.chainid), ".contracts.json")
        );
        AtreidConfig config = AtreidConfig(vm.parseJsonAddress(d, ".contracts.AtreidConfig"));

        address[] memory list = new address[](1);
        list[0] = admin;
        vm.startBroadcast(pk);
        timelock = address(new TimelockController(delay, list, list, address(0)));
        config.grantRole(config.DEFAULT_ADMIN_ROLE(), timelock);
        config.grantRole(config.GUARDIAN_ROLE(), guardian);
        config.grantRole(config.CALENDAR_ROLE(), keeper);
        config.grantRole(config.KEEPER_ROLE(), keeper);
        config.renounceRole(config.DEFAULT_ADMIN_ROLE(), deployer);
        vm.stopBroadcast();

        string memory k = "h";
        vm.serializeAddress(k, "TimelockController", timelock);
        vm.serializeAddress(k, "admin", admin);
        vm.serializeAddress(k, "guardian", guardian);
        string memory json = vm.serializeUint(k, "minDelay", delay);
        vm.writeJson(
            json, string.concat(vm.projectRoot(), "/../deployments/", vm.toString(block.chainid), ".handover.json")
        );
        console.log("timelock", timelock);
    }
}
