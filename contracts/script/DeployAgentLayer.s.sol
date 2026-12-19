// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoseidon2} from "poseidon2-evm/IPoseidon2.sol";
import {AnchorVault} from "../src/AnchorVault.sol";
import {CreditRegistry} from "../src/CreditRegistry.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {LeaseRegistry} from "../src/veil/LeaseRegistry.sol";
import {PriceEpochs} from "../src/veil/PriceEpochs.sol";
import {AgentRegistry} from "../src/agentlayer/AgentRegistry.sol";
import {CutEnforcer} from "../src/agentlayer/CutEnforcer.sol";
import {HandshakeRoster} from "../src/agentlayer/HandshakeRoster.sol";
import {HandshakeGate} from "../src/agentlayer/HandshakeGate.sol";
import {Logbook} from "../src/agentlayer/Logbook.sol";
import {StandingOrders} from "../src/agentlayer/StandingOrders.sol";
import {PilotDesk} from "../src/agentlayer/PilotDesk.sol";

/// TESTNET ONLY (chain 46630). Deploys the agent layer (docs/19) next to the 46630 core contracts:
/// AgentRegistry, CutEnforcer, HandshakeRoster (hashed by the core Poseidon2Hasher), the handshake verifier,
/// HandshakeGate, Logbook, StandingOrders and PilotDesk. Like the other add-ons they change no core contract, take
/// no role and have no admin function, and nothing on the mainnet path references them.
///
/// Reads the core addresses from deployments/46630.contracts.json; USDG is the token the core AnchorVault lends.
/// Env: DEPLOYER_PK; HANDSHAKE_VERIFIER (optional) names an already deployed verifier, otherwise the bb verifier
/// in src/verifiers/handshake.sol is deployed. Prints "ADDON <name> <address>" lines.
contract DeployAgentLayer is Script {
    uint256 public constant TESTNET_CHAIN_ID = 46630;
    uint256 public constant PILOT_MIN_BOND = 25e6;
    uint256 public constant PILOT_MAX_BUDGET = 1000e6;
    string public constant HANDSHAKE_ARTIFACT = "verifiers/handshake.sol:HonkVerifier";

    struct Core {
        LeaseRegistry leases;
        CreditRegistry credit;
        PriceEpochs epochs;
        IPoseidon2 hasher;
        /// USDG is the token this vault lends.
        AnchorVault vault;
        /// 0 deploys the bb verifier.
        IVerifier handshakeVerifier;
    }

    struct Out {
        AgentRegistry registry;
        CutEnforcer cutEnforcer;
        HandshakeRoster roster;
        IVerifier handshakeVerifier;
        HandshakeGate gate;
        Logbook logbook;
        StandingOrders orders;
        PilotDesk pilotDesk;
    }

    function run() external virtual returns (Out memory o) {
        _onlyTestnet();
        uint256 pk = vm.envUint("DEPLOYER_PK");
        Core memory c = readCore();
        vm.startBroadcast(pk);
        o = deploy(c);
        vm.stopBroadcast();
        console.log("ADDON AgentRegistry", address(o.registry));
        console.log("ADDON CutEnforcer", address(o.cutEnforcer));
        console.log("ADDON HandshakeRoster", address(o.roster));
        console.log("ADDON HandshakeVerifier", address(o.handshakeVerifier));
        console.log("ADDON HandshakeGate", address(o.gate));
        console.log("ADDON Logbook", address(o.logbook));
        console.log("ADDON StandingOrders", address(o.orders));
        console.log("ADDON PilotDesk", address(o.pilotDesk));
    }

    function readCore() public view returns (Core memory c) {
        _onlyTestnet();
        string memory d = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/46630.contracts.json"));
        require(vm.parseJsonUint(d, ".chainId") == TESTNET_CHAIN_ID, "DeployAgentLayer: wrong contracts file");
        c.leases = LeaseRegistry(vm.parseJsonAddress(d, ".contracts.LeaseRegistry"));
        c.credit = CreditRegistry(vm.parseJsonAddress(d, ".contracts.CreditRegistry"));
        c.epochs = PriceEpochs(vm.parseJsonAddress(d, ".contracts.PriceEpochs"));
        c.hasher = IPoseidon2(vm.parseJsonAddress(d, ".contracts.Poseidon2Hasher"));
        c.vault = AnchorVault(vm.parseJsonAddress(d, ".contracts.AnchorVault"));
        c.handshakeVerifier = IVerifier(vm.envOr("HANDSHAKE_VERIFIER", address(0)));
    }

    function deploy(Core memory c) public returns (Out memory o) {
        _onlyTestnet();
        require(address(c.leases.credit()) == address(c.credit), "DeployAgentLayer: credit is not the core's");
        require(address(c.leases.epochs()) == address(c.epochs), "DeployAgentLayer: epochs are not the core's");
        require(address(c.leases.vault()) == address(c.vault), "DeployAgentLayer: vault is not the core's");
        require(address(c.hasher).code.length != 0, "DeployAgentLayer: no hasher");
        o.handshakeVerifier = address(c.handshakeVerifier) != address(0)
            ? c.handshakeVerifier
            : IVerifier(vm.deployCode(HANDSHAKE_ARTIFACT));
        require(address(o.handshakeVerifier).code.length != 0, "DeployAgentLayer: no handshake verifier");
        o.registry = new AgentRegistry(c.leases);
        o.cutEnforcer = new CutEnforcer(o.registry);
        o.roster = new HandshakeRoster(o.registry, c.leases, c.credit, c.hasher);
        o.gate = new HandshakeGate(o.handshakeVerifier, o.roster);
        o.logbook = new Logbook(c.leases, o.registry);
        o.orders = new StandingOrders(c.leases, o.registry, c.epochs);
        o.pilotDesk = new PilotDesk(IERC20(c.vault.asset()), o.registry, PILOT_MIN_BOND, PILOT_MAX_BUDGET);
    }

    function _onlyTestnet() internal view {
        require(block.chainid == TESTNET_CHAIN_ID, "DeployAgentLayer: testnet 46630 only");
    }
}
