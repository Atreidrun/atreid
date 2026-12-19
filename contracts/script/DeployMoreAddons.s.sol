// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {AnchorVault} from "../src/AnchorVault.sol";
import {CreditRegistry} from "../src/CreditRegistry.sol";
import {OracleRouter} from "../src/OracleRouter.sol";
import {AtreidConfig} from "../src/AtreidConfig.sol";
import {LeaseRegistry} from "../src/veil/LeaseRegistry.sol";
import {BondMarket} from "../src/addons/BondMarket.sol";
import {KnotDesk} from "../src/addons/KnotDesk.sol";
import {YieldRouter} from "../src/addons/YieldRouter.sol";
import {TideHedge} from "../src/addons/TideHedge.sol";
import {LanternStake} from "../src/addons/LanternStake.sol";
import {AgentEquity} from "../src/addons/AgentEquity.sol";
import {MockReserveStrategy} from "./TestnetReserveMock.sol";

/// TESTNET ONLY (chain 46630). Deploys the remaining roadmap add-ons next to the 46630 core contracts: Agent
/// Bonds (BondMarket), Knot (KnotDesk), Idle yield routing (YieldRouter over a MOCK_ reserve strategy), Perps
/// (TideHedge), Veil v2 staking (LanternStake) and Agent Equity (AgentEquity). Like DeployAddons, they change no
/// core contract, take no role and have no admin function, and nothing on the mainnet path references them.
///
/// Tier floors are Taut (1) on testnet so the add-ons can be tried with young Leases; a mainnet version would
/// start higher. TideHedge lists every testnet asset whose feed the core oracle prices now, up to 8.
///
/// Reads the core addresses from deployments/46630.contracts.json and the assets from
/// deployments/config/46630.json. Env: DEPLOYER_PK. Prints "ADDON <name> <address>" lines.
contract DeployMoreAddons is Script {
    uint256 public constant TESTNET_CHAIN_ID = 46630;

    uint16 public constant BOND_COLLATERAL_BPS = 2000;
    uint256 public constant BOND_MAX_FACE = 2_000e6;
    uint16 public constant KNOT_MIN_COLLATERAL_BPS = 2500;
    uint256 public constant KNOT_MAX_LINE = 2_000e6;
    uint256 public constant RESERVE_RATE_WAD = 0.04e18;
    uint16 public constant ROUTER_MAX_STRATEGY_BPS = 5000;
    uint256 public constant ROUTER_LOW_UTIL = 0.5e18;
    uint256 public constant ROUTER_HIGH_UTIL = 0.8e18;
    uint256 public constant ROUTER_CAP = 5_000e6;
    uint256 public constant STAKE_MAX_PER_MEMBER = 2_000e6;
    uint256 public constant EQUITY_MAX_RAISE = 2_000e6;
    uint8 public constant TESTNET_TIER_FLOOR = 1;

    struct Core {
        AnchorVault vault;
        AtreidConfig config;
        LeaseRegistry leases;
        CreditRegistry credit;
        OracleRouter oracle;
        address[] assets;
    }

    struct Out {
        BondMarket bonds;
        KnotDesk knot;
        MockReserveStrategy strategy;
        YieldRouter router;
        TideHedge hedge;
        LanternStake stake;
        AgentEquity equity;
    }

    function run() external returns (Out memory o) {
        _onlyTestnet();
        uint256 pk = vm.envUint("DEPLOYER_PK");
        Core memory c = readCore();
        vm.startBroadcast(pk);
        o = deploy(c);
        vm.stopBroadcast();
        console.log("ADDON BondMarket", address(o.bonds));
        console.log("ADDON KnotDesk", address(o.knot));
        console.log("ADDON MockReserveStrategy", address(o.strategy));
        console.log("ADDON YieldRouter", address(o.router));
        console.log("ADDON TideHedge", address(o.hedge));
        console.log("ADDON LanternStake", address(o.stake));
        console.log("ADDON AgentEquity", address(o.equity));
    }

    function readCore() public view returns (Core memory c) {
        _onlyTestnet();
        string memory root = vm.projectRoot();
        string memory d = vm.readFile(string.concat(root, "/../deployments/46630.contracts.json"));
        string memory cfg = vm.readFile(string.concat(root, "/../deployments/config/46630.json"));
        require(vm.parseJsonUint(d, ".chainId") == TESTNET_CHAIN_ID, "DeployMoreAddons: wrong contracts file");
        c.vault = AnchorVault(vm.parseJsonAddress(d, ".contracts.AnchorVault"));
        c.config = AtreidConfig(vm.parseJsonAddress(d, ".contracts.AtreidConfig"));
        c.leases = LeaseRegistry(vm.parseJsonAddress(d, ".contracts.LeaseRegistry"));
        c.credit = CreditRegistry(vm.parseJsonAddress(d, ".contracts.CreditRegistry"));
        c.oracle = OracleRouter(vm.parseJsonAddress(d, ".contracts.OracleRouter"));
        uint256 n;
        while (vm.keyExistsJson(cfg, string.concat(".assets[", vm.toString(n), "].token"))) ++n;
        c.assets = new address[](n);
        for (uint256 i; i < n; ++i) {
            c.assets[i] = vm.parseJsonAddress(cfg, string.concat(".assets[", vm.toString(i), "].token"));
        }
    }

    function deploy(Core memory c) public returns (Out memory o) {
        _onlyTestnet();
        IERC20 usdg = IERC20(c.vault.asset());
        o.bonds =
            new BondMarket(c.leases, c.credit, c.config, usdg, TESTNET_TIER_FLOOR, BOND_COLLATERAL_BPS, BOND_MAX_FACE);
        o.knot = new KnotDesk(
            c.vault, c.leases, c.credit, c.config, TESTNET_TIER_FLOOR, KNOT_MIN_COLLATERAL_BPS, KNOT_MAX_LINE
        );
        o.strategy = new MockReserveStrategy(usdg, RESERVE_RATE_WAD);
        o.router = new YieldRouter(
            c.vault,
            IERC4626(address(o.strategy)),
            c.config,
            ROUTER_MAX_STRATEGY_BPS,
            ROUTER_LOW_UTIL,
            ROUTER_HIGH_UTIL,
            ROUTER_CAP
        );
        o.hedge = new TideHedge(c.oracle, pricedAssets(c), hedgeParams());
        o.stake = new LanternStake(c.leases, STAKE_MAX_PER_MEMBER);
        o.equity = new AgentEquity(c.leases, c.credit, TESTNET_TIER_FLOOR, EQUITY_MAX_RAISE);
    }

    /// Assets the core oracle prices now (listed feeds), in config order, at most TideHedge.MAX_ASSETS.
    function pricedAssets(Core memory c) public view returns (address[] memory out) {
        address[] memory tmp = new address[](c.assets.length);
        uint256 n;
        for (uint256 i; i < c.assets.length && n < 8; ++i) {
            try c.oracle.getPrice(c.assets[i]) returns (uint256 p, bool, uint64) {
                if (p != 0) tmp[n++] = c.assets[i];
            } catch {}
        }
        require(n != 0, "DeployMoreAddons: no priced asset");
        out = new address[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = tmp[i];
        }
    }

    function hedgeParams() public pure returns (TideHedge.Params memory) {
        return TideHedge.Params({
            maxLeverage: 5,
            feeBps: 10,
            spreadBps: 10,
            carryBps: 1000,
            maintBps: 500,
            liqFeeBps: 100,
            profitCapBps: 30_000,
            maxOiBps: 5000,
            lpCap: 5_000e6
        });
    }

    function _onlyTestnet() internal view {
        require(block.chainid == TESTNET_CHAIN_ID, "DeployMoreAddons: testnet 46630 only");
    }
}
