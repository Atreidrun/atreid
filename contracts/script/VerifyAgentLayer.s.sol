// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {console} from "forge-std/Script.sol";
import {DeployAgentLayer} from "./DeployAgentLayer.s.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {AgentRegistry} from "../src/agentlayer/AgentRegistry.sol";
import {CutEnforcer} from "../src/agentlayer/CutEnforcer.sol";
import {HandshakeRoster} from "../src/agentlayer/HandshakeRoster.sol";
import {HandshakeGate} from "../src/agentlayer/HandshakeGate.sol";
import {Logbook} from "../src/agentlayer/Logbook.sol";
import {StandingOrders} from "../src/agentlayer/StandingOrders.sol";
import {PilotDesk} from "../src/agentlayer/PilotDesk.sol";

/// Read only. Checks the testnet agent layer against the core in deployments/46630.contracts.json: every address
/// has code, every contract is wired to that core and to the other agent layer contracts with the limits in
/// DeployAgentLayer, and none of them answers to an owner, admin or role call or carries a proxy slot.
///
/// Addresses come from env (AGENT_REGISTRY, CUT_ENFORCER, HANDSHAKE_ROSTER, HANDSHAKE_VERIFIER, HANDSHAKE_GATE,
/// LOGBOOK, STANDING_ORDERS, PILOT_DESK), and any not set from the JSON at AGENT_LAYER_JSON (default
/// deployments/46630.addons.json, key .contracts.<Name>.address). Prints "VerifyAgentLayer: pass" or reverts
/// with the first mismatch. run() sends no transaction.
contract VerifyAgentLayer is DeployAgentLayer {
    /// EIP-1967 implementation and admin slots: zero on a contract that is not a proxy.
    bytes32 internal constant IMPLEMENTATION_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 internal constant ADMIN_SLOT = 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103;

    function run() external view override returns (Out memory o) {
        Core memory c = readCore();
        o = readOut();
        check(c, o);
        console.log("VerifyAgentLayer: pass");
    }

    function readOut() public view returns (Out memory o) {
        o.registry = AgentRegistry(_at("AgentRegistry", "AGENT_REGISTRY"));
        o.cutEnforcer = CutEnforcer(_at("CutEnforcer", "CUT_ENFORCER"));
        o.roster = HandshakeRoster(_at("HandshakeRoster", "HANDSHAKE_ROSTER"));
        o.handshakeVerifier = IVerifier(_at("HandshakeVerifier", "HANDSHAKE_VERIFIER"));
        o.gate = HandshakeGate(_at("HandshakeGate", "HANDSHAKE_GATE"));
        o.logbook = Logbook(_at("Logbook", "LOGBOOK"));
        o.orders = StandingOrders(_at("StandingOrders", "STANDING_ORDERS"));
        o.pilotDesk = PilotDesk(_at("PilotDesk", "PILOT_DESK"));
    }

    function check(Core memory c, Out memory o) public view {
        // The core itself hangs together.
        _eq(address(c.leases.credit()), address(c.credit), "core.credit");
        _eq(address(c.leases.epochs()), address(c.epochs), "core.epochs");
        _eq(address(c.leases.vault()), address(c.vault), "core.vault");

        _eq(address(o.registry.leases()), address(c.leases), "registry.leases");
        require(o.registry.MAX_DEPTH() == 3 && o.registry.MAX_CHILDREN() == 16, "VerifyAgentLayer: registry.limits");

        _eq(address(o.cutEnforcer.registry()), address(o.registry), "cutEnforcer.registry");

        _eq(address(o.roster.registry()), address(o.registry), "roster.registry");
        _eq(address(o.roster.leases()), address(c.leases), "roster.leases");
        _eq(address(o.roster.credit()), address(c.credit), "roster.credit");
        _eq(address(o.roster.hasher()), address(c.hasher), "roster.hasher");
        require(
            o.roster.EPOCH() == 1 hours && o.roster.FRESH() == 12 hours
                && o.roster.HS_LEAF() == 0x68616e647368616b652e6c656166,
            "VerifyAgentLayer: roster.constants"
        );

        _eq(address(o.gate.verifier()), address(o.handshakeVerifier), "gate.verifier");
        _eq(address(o.gate.roster()), address(o.roster), "gate.roster");

        _eq(address(o.logbook.leases()), address(c.leases), "logbook.leases");
        _eq(address(o.logbook.registry()), address(o.registry), "logbook.registry");

        _eq(address(o.orders.leases()), address(c.leases), "orders.leases");
        _eq(address(o.orders.registry()), address(o.registry), "orders.registry");
        _eq(address(o.orders.epochs()), address(c.epochs), "orders.epochs");

        _eq(address(o.pilotDesk.usdg()), c.vault.asset(), "pilotDesk.usdg");
        _eq(address(o.pilotDesk.registry()), address(o.registry), "pilotDesk.registry");
        require(o.pilotDesk.minBond() == PILOT_MIN_BOND, "VerifyAgentLayer: pilotDesk.minBond");
        require(o.pilotDesk.maxBudget() == PILOT_MAX_BUDGET, "VerifyAgentLayer: pilotDesk.maxBudget");

        _noAdmin(address(o.registry), "AgentRegistry");
        _noAdmin(address(o.cutEnforcer), "CutEnforcer");
        _noAdmin(address(o.roster), "HandshakeRoster");
        _noAdmin(address(o.handshakeVerifier), "HandshakeVerifier");
        _noAdmin(address(o.gate), "HandshakeGate");
        _noAdmin(address(o.logbook), "Logbook");
        _noAdmin(address(o.orders), "StandingOrders");
        _noAdmin(address(o.pilotDesk), "PilotDesk");
    }

    /// No owner, admin or role function answers, and both EIP-1967 proxy slots are empty.
    function _noAdmin(address a, string memory name) internal view {
        require(a.code.length != 0, string.concat("VerifyAgentLayer: no code at ", name));
        bytes[7] memory probes = [
            abi.encodeWithSignature("owner()"),
            abi.encodeWithSignature("pendingOwner()"),
            abi.encodeWithSignature("admin()"),
            abi.encodeWithSignature("DEFAULT_ADMIN_ROLE()"),
            abi.encodeWithSignature("hasRole(bytes32,address)", bytes32(0), address(0xdead)),
            abi.encodeWithSignature("getRoleAdmin(bytes32)", bytes32(0)),
            abi.encodeWithSignature("implementation()")
        ];
        for (uint256 i; i < probes.length; ++i) {
            (bool ok,) = a.staticcall(probes[i]);
            require(!ok, string.concat("VerifyAgentLayer: admin function on ", name));
        }
        require(
            vm.load(a, IMPLEMENTATION_SLOT) == bytes32(0) && vm.load(a, ADMIN_SLOT) == bytes32(0),
            string.concat("VerifyAgentLayer: proxy slot on ", name)
        );
    }

    function _at(string memory name, string memory envKey) internal view returns (address x) {
        x = vm.envOr(envKey, address(0));
        if (x == address(0)) {
            string memory path =
                vm.envOr("AGENT_LAYER_JSON", string.concat(vm.projectRoot(), "/../deployments/46630.addons.json"));
            string memory j = vm.readFile(path);
            require(vm.parseJsonUint(j, ".chainId") == block.chainid, "VerifyAgentLayer: wrong add-ons file");
            x = vm.parseJsonAddress(j, string.concat(".contracts.", name, ".address"));
        }
        require(x.code.length != 0, string.concat("VerifyAgentLayer: no code at ", name));
    }

    function _eq(address a, address b, string memory what) internal pure {
        require(a == b && a != address(0), string.concat("VerifyAgentLayer: ", what));
    }
}
