// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {AnchorVault} from "../src/AnchorVault.sol";
import {AtreidConfig} from "../src/AtreidConfig.sol";
import {LeaseRegistry} from "../src/veil/LeaseRegistry.sol";
import {TrancheVault} from "../src/addons/TrancheVault.sol";
import {RiggerPool} from "../src/addons/RiggerPool.sol";

/// TESTNET ONLY (chain 46630). Deploys the two roadmap add-ons, Tranches (TrancheVault) and Riggers
/// (RiggerPool), next to the 46630 core contracts. They change no core contract, take no role and have no
/// admin function. They are not part of the mainnet path: ops/deploy-ci/run.sh, Deploy, Configure and
/// HandOver never reference them, and this script refuses every chain but 46630.
///
/// Reads the core addresses from deployments/46630.contracts.json and the loss reporter (the keeper) from
/// roles.keeper in deployments/46630.json. Env: DEPLOYER_PK. Prints "ADDON <name> <address>" lines.
contract DeployAddons is Script {
    uint256 public constant TESTNET_CHAIN_ID = 46630;

    // Testnet parameters: small caps in the spirit of docs/18 section 13.
    uint256 public constant SENIOR_RATE_WAD = 0.04e18; // target senior coupon, 4% a year
    uint16 public constant MIN_JUNIOR_BPS = 2000; // junior at least 20% of the total
    uint256 public constant SENIOR_CAP = 4_000e6;
    uint256 public constant JUNIOR_CAP = 2_000e6;
    uint256 public constant MAX_BACKING_PER_LEASE = 1_000e6;

    struct Core {
        AnchorVault vault;
        AtreidConfig config;
        LeaseRegistry leases;
        address insuranceFund;
        address keeper;
    }

    function run() external returns (TrancheVault tranches, RiggerPool riggers) {
        _onlyTestnet();
        uint256 pk = vm.envUint("DEPLOYER_PK");
        Core memory c = readCore();
        vm.startBroadcast(pk);
        (tranches, riggers) = deploy(c);
        vm.stopBroadcast();
        console.log("ADDON TrancheVault", address(tranches));
        console.log("ADDON RiggerPool", address(riggers));
    }

    /// Core addresses and the keeper, from the 46630 deployment files.
    function readCore() public view returns (Core memory c) {
        _onlyTestnet();
        string memory root = vm.projectRoot();
        string memory d = vm.readFile(string.concat(root, "/../deployments/46630.contracts.json"));
        string memory r = vm.readFile(string.concat(root, "/../deployments/46630.json"));
        require(vm.parseJsonUint(d, ".chainId") == TESTNET_CHAIN_ID, "DeployAddons: wrong contracts file");
        require(vm.parseJsonUint(r, ".chainId") == TESTNET_CHAIN_ID, "DeployAddons: wrong deployment file");
        c.vault = AnchorVault(vm.parseJsonAddress(d, ".contracts.AnchorVault"));
        c.config = AtreidConfig(vm.parseJsonAddress(d, ".contracts.AtreidConfig"));
        c.leases = LeaseRegistry(vm.parseJsonAddress(d, ".contracts.LeaseRegistry"));
        c.insuranceFund = vm.parseJsonAddress(d, ".contracts.InsuranceFund");
        c.keeper = vm.parseJsonAddress(r, ".roles.keeper");
    }

    /// The two constructors. The add-on constructors also check that vault, registry, config and Insurance
    /// Fund belong to one deployment.
    function deploy(Core memory c) public returns (TrancheVault tranches, RiggerPool riggers) {
        _onlyTestnet();
        require(c.keeper != address(0), "DeployAddons: no keeper");
        tranches = new TrancheVault(c.vault, c.config, SENIOR_RATE_WAD, MIN_JUNIOR_BPS, SENIOR_CAP, JUNIOR_CAP);
        riggers = new RiggerPool(c.vault, c.leases, c.config, c.insuranceFund, c.keeper, MAX_BACKING_PER_LEASE);
    }

    function _onlyTestnet() internal view {
        require(block.chainid == TESTNET_CHAIN_ID, "DeployAddons: testnet 46630 only");
    }
}
