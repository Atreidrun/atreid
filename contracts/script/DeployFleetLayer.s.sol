// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {VerifyAgentLayer} from "./VerifyAgentLayer.s.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {ShieldedPool} from "../src/veil/ShieldedPool.sol";
import {AgentRegistry} from "../src/agentlayer/AgentRegistry.sol";
import {HandshakeRoster} from "../src/agentlayer/HandshakeRoster.sol";
import {StormDesk} from "../src/agentlayer/StormDesk.sol";
import {Fleet} from "../src/agentlayer/Fleet.sol";
import {TreatyDesk} from "../src/agentlayer/TreatyDesk.sol";
import {HerdGuard} from "../src/agentlayer/HerdGuard.sol";

/// TESTNET ONLY (chain 46630). Deploys Fleet, TreatyDesk and HerdGuard with their verifiers (docs/21) next to the core
/// and the agent layer already in deployments/, then checks the wiring. It changes no core contract and takes no role.
/// Env: DEPLOYER_PK. Prints "ADDON <name> <address>" lines. ops/scripts/record-fleet.mjs relies on the deploy order.
contract DeployFleetLayer is VerifyAgentLayer {
    /// The same order of size as the other testnet caps; a bond can't be raised later.
    uint128 public constant MAX_BOND = 100e6;
    string public constant TREATY_ARTIFACT = "verifiers/treaty.sol:HonkVerifier";
    string public constant HERD_ARTIFACT = "verifiers/herd.sol:HonkVerifier";

    function runFleet() external returns (Fleet f, TreatyDesk t, HerdGuard h) {
        _onlyTestnet();
        uint256 pk = vm.envUint("DEPLOYER_PK");
        (ShieldedPool pool, AgentRegistry reg, HandshakeRoster roster, StormDesk storms) = _existing();
        vm.startBroadcast(pk);
        (f, t, h) = deployFleet(pool, reg, roster, storms);
        vm.stopBroadcast();
        checkFleet(f, t, h, pool, reg, roster, storms);
        console.log("ADDON TreatyVerifier", address(t.verifier()));
        console.log("ADDON HerdVerifier", address(h.verifier()));
        console.log("ADDON Fleet", address(f));
        console.log("ADDON TreatyDesk", address(t));
        console.log("ADDON HerdGuard", address(h));
    }

    /// Read only. Checks the contracts recorded in deployments/46630.addons.json against the live core.
    function verifyDeployed() external view {
        _onlyTestnet();
        (ShieldedPool pool, AgentRegistry reg, HandshakeRoster roster, StormDesk storms) = _existing();
        TreatyDesk t = TreatyDesk(_at("TreatyDesk", "TREATY_DESK"));
        HerdGuard h = HerdGuard(_at("HerdGuard", "HERD_GUARD"));
        _eq(address(t.verifier()), _at("TreatyVerifier", "TREATY_VERIFIER"), "treaty.verifier");
        _eq(address(h.verifier()), _at("HerdVerifier", "HERD_VERIFIER"), "herd.verifier");
        checkFleet(Fleet(_at("Fleet", "FLEET")), t, h, pool, reg, roster, storms);
        console.log("VerifyFleetLayer: pass");
    }

    function deployFleet(ShieldedPool pool, AgentRegistry reg, HandshakeRoster roster, StormDesk storms)
        public
        returns (Fleet f, TreatyDesk t, HerdGuard h)
    {
        _onlyTestnet();
        IVerifier tv = IVerifier(vm.deployCode(TREATY_ARTIFACT));
        IVerifier hv = IVerifier(vm.deployCode(HERD_ARTIFACT));
        f = new Fleet(reg, storms);
        t = new TreatyDesk(IERC20(pool.vault().asset()), roster, tv, MAX_BOND);
        h = new HerdGuard(reg, hv);
    }

    function checkFleet(
        Fleet f,
        TreatyDesk t,
        HerdGuard h,
        ShieldedPool pool,
        AgentRegistry reg,
        HandshakeRoster roster,
        StormDesk storms
    ) public view {
        address leases = address(pool.leases());
        _eq(address(storms.pool()), address(pool), "fleet.storms.pool");
        _eq(address(f.registry()), address(reg), "fleet.registry");
        _eq(address(f.leases()), leases, "fleet.leases");
        _eq(address(f.storms()), address(storms), "fleet.storms");
        _eq(address(t.usdg()), pool.vault().asset(), "treaty.usdg");
        _eq(address(t.roster()), address(roster), "treaty.roster");
        _eq(address(h.registry()), address(reg), "herd.registry");
        _eq(address(h.leases()), leases, "herd.leases");
        require(t.maxBond() == MAX_BOND, "DeployFleetLayer: bond cap");
        require(address(t.verifier()) != address(h.verifier()), "DeployFleetLayer: one verifier for two circuits");
        _noAdmin(address(f), "Fleet");
        _noAdmin(address(t), "TreatyDesk");
        _noAdmin(address(h), "HerdGuard");
        _noAdmin(address(t.verifier()), "TreatyVerifier");
        _noAdmin(address(h.verifier()), "HerdVerifier");
    }

    function _existing()
        internal
        view
        returns (ShieldedPool pool, AgentRegistry reg, HandshakeRoster roster, StormDesk storms)
    {
        string memory d = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/46630.contracts.json"));
        pool = ShieldedPool(vm.parseJsonAddress(d, ".contracts.ShieldedPool"));
        reg = AgentRegistry(_at("AgentRegistry", "AGENT_REGISTRY"));
        roster = HandshakeRoster(_at("HandshakeRoster", "HANDSHAKE_ROSTER"));
        storms = StormDesk(_at("StormDesk", "STORM_DESK"));
    }
}
