// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {AtreidConfig} from "../src/AtreidConfig.sol";
import {Caps} from "./Caps.sol";

/// R3. Fails (reverts) unless every role ended where it should. Read only.
contract VerifyRoles is Script {
    function run() external view {
        string memory chain = vm.toString(block.chainid);
        string memory d = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/", chain, ".contracts.json"));
        string memory h = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/", chain, ".handover.json"));
        AtreidConfig config = AtreidConfig(vm.parseJsonAddress(d, ".contracts.AtreidConfig"));
        TimelockController tl = TimelockController(payable(vm.parseJsonAddress(h, ".TimelockController")));
        address admin = vm.envAddress("ATREID_ADMIN_ADDRESS");
        address guardian = vm.envAddress("ATREID_GUARDIAN_ADDRESS");
        address deployer = vm.envAddress("DEPLOYER_ADDRESS");

        bytes32 A = config.DEFAULT_ADMIN_ROLE();
        require(config.hasRole(A, address(tl)), "timelock is not admin");
        require(config.getRoleMemberCount(A) == 1, "extra admins");
        require(!config.hasRole(A, deployer), "deployer still admin");
        require(!config.hasRole(config.GUARDIAN_ROLE(), deployer), "deployer still guardian");
        require(!config.hasRole(config.CALENDAR_ROLE(), deployer), "deployer still calendar");
        require(!config.hasRole(config.KEEPER_ROLE(), deployer), "deployer still keeper");
        require(config.hasRole(config.GUARDIAN_ROLE(), guardian), "guardian missing");
        require(config.getRoleMemberCount(config.GUARDIAN_ROLE()) == 1, "extra guardians");

        require(tl.hasRole(tl.PROPOSER_ROLE(), admin), "admin not proposer");
        require(tl.hasRole(tl.EXECUTOR_ROLE(), admin), "admin not executor");
        require(!tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), deployer), "deployer is timelock admin");
        uint256 want = block.chainid == 4663 ? Caps.MAINNET_MIN_DELAY : Caps.TESTNET_MIN_DELAY;
        require(tl.getMinDelay() == want, "wrong minDelay");
        console.log("VerifyRoles: pass");
    }
}
