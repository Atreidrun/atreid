// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {console} from "forge-std/Script.sol";
import {DeployAddonsMainnet} from "./DeployAddonsMainnet.s.sol";
import {TrancheVault} from "../src/addons/TrancheVault.sol";
import {RiggerPool} from "../src/addons/RiggerPool.sol";
import {BondMarket} from "../src/addons/BondMarket.sol";
import {KnotDesk} from "../src/addons/KnotDesk.sol";
import {ReserveStrategy} from "../src/addons/ReserveStrategy.sol";
import {YieldRouter} from "../src/addons/YieldRouter.sol";
import {TideHedge} from "../src/addons/TideHedge.sol";
import {LanternStake} from "../src/addons/LanternStake.sol";
import {AgentEquity} from "../src/addons/AgentEquity.sol";

/// Read only. Checks the mainnet add-ons in deployments/4663.addons.json against the core in
/// deployments/4663.contracts.json: every address has code, and every add-on is wired to that core with the caps
/// in DeployAddonsMainnet. Prints "VerifyAddons: pass" or reverts with the first mismatch.
/// It inherits the deploy script instead of creating it: that contract holds the bytecode of all nine add-ons and
/// does not fit under the 16,777,216 gas cap per transaction (found in the mainnet fork rehearsal of 2026-12-14).
/// run() reads and checks only; it sends no transaction.
contract VerifyAddons is DeployAddonsMainnet {
    function run() external view override returns (Out memory o) {
        Core memory c = readCore();
        string memory a = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/4663.addons.json"));
        require(vm.parseJsonUint(a, ".chainId") == block.chainid, "VerifyAddons: wrong add-ons file");
        o.tranches = TrancheVault(_at(a, "TrancheVault"));
        o.riggers = RiggerPool(_at(a, "RiggerPool"));
        o.bonds = BondMarket(_at(a, "BondMarket"));
        o.knot = KnotDesk(_at(a, "KnotDesk"));
        o.strategy = ReserveStrategy(_at(a, "ReserveStrategy"));
        o.router = YieldRouter(_at(a, "YieldRouter"));
        o.hedge = TideHedge(_at(a, "TideHedge"));
        o.stake = LanternStake(_at(a, "LanternStake"));
        o.equity = AgentEquity(_at(a, "AgentEquity"));
        check(c, o);
        console.log("VerifyAddons: pass");
    }

    function _at(string memory a, string memory name) internal view returns (address x) {
        x = vm.parseJsonAddress(a, string.concat(".contracts.", name, ".address"));
        require(x.code.length != 0, string.concat("VerifyAddons: no code at ", name));
    }
}
