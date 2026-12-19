// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {VerifyAgentLayer} from "./VerifyAgentLayer.s.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {ShieldedPool} from "../src/veil/ShieldedPool.sol";
import {PilotDesk} from "../src/agentlayer/PilotDesk.sol";
import {StormDesk} from "../src/agentlayer/StormDesk.sol";

/// TESTNET ONLY (chain 46630). Deploys the `storm` verifier and StormDesk (docs/20 section 2) next to the core and
/// the agent layer already in deployments/, then checks the wiring. It changes no core contract and takes no role.
/// Env: DEPLOYER_PK; STORM_VERIFIER (optional) names an already deployed verifier; PILOT_DESK (optional) overrides
/// deployments/46630.addons.json. Prints "ADDON <name> <address>" lines.
contract DeployStormDesk is VerifyAgentLayer {
    uint128 public constant STORM_FEE = 0.5e6;
    string public constant STORM_ARTIFACT = "verifiers/storm.sol:HonkVerifier";

    function runStorm() external returns (StormDesk desk) {
        _onlyTestnet();
        uint256 pk = vm.envUint("DEPLOYER_PK");
        string memory d = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/46630.contracts.json"));
        ShieldedPool pool = ShieldedPool(vm.parseJsonAddress(d, ".contracts.ShieldedPool"));
        PilotDesk pilots = PilotDesk(_at("PilotDesk", "PILOT_DESK"));
        IVerifier v = IVerifier(vm.envOr("STORM_VERIFIER", address(0)));
        vm.startBroadcast(pk);
        desk = deployStorm(pool, pilots, v);
        vm.stopBroadcast();
        checkStorm(desk, pool, pilots);
        console.log("ADDON StormVerifier", address(desk.verifier()));
        console.log("ADDON StormDesk", address(desk));
    }

    /// Read only. Checks the StormDesk recorded in deployments/46630.addons.json against the live core.
    function verifyDeployed() external view {
        _onlyTestnet();
        string memory d = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/46630.contracts.json"));
        ShieldedPool pool = ShieldedPool(vm.parseJsonAddress(d, ".contracts.ShieldedPool"));
        StormDesk desk = StormDesk(_at("StormDesk", "STORM_DESK"));
        _eq(address(desk.verifier()), _at("StormVerifier", "STORM_VERIFIER"), "storm.verifier");
        checkStorm(desk, pool, PilotDesk(_at("PilotDesk", "PILOT_DESK")));
        console.log("VerifyStormDesk: pass");
    }

    function deployStorm(ShieldedPool pool, PilotDesk pilots, IVerifier v) public returns (StormDesk) {
        _onlyTestnet();
        if (address(v) == address(0)) v = IVerifier(vm.deployCode(STORM_ARTIFACT));
        require(address(v).code.length != 0, "DeployStormDesk: no storm verifier");
        return new StormDesk(pool, pool.risk(), pool.epochs(), pilots, v, IERC20(pool.vault().asset()), STORM_FEE);
    }

    function checkStorm(StormDesk desk, ShieldedPool pool, PilotDesk pilots) public view {
        _eq(address(desk.pool()), address(pool), "storm.pool");
        _eq(address(desk.vault()), address(pool.vault()), "storm.vault");
        _eq(address(desk.risk()), address(pool.risk()), "storm.risk");
        _eq(address(desk.epochs()), address(pool.epochs()), "storm.epochs");
        _eq(address(desk.pilots()), address(pilots), "storm.pilots");
        _eq(address(pilots.registry().leases()), address(pool.leases()), "storm.leases");
        _eq(address(desk.usdg()), pool.vault().asset(), "storm.usdg");
        require(desk.fee() == STORM_FEE, "DeployStormDesk: fee");
        _noAdmin(address(desk), "StormDesk");
        _noAdmin(address(desk.verifier()), "StormVerifier");
    }
}
