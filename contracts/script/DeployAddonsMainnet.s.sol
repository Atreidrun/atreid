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
import {TrancheVault} from "../src/addons/TrancheVault.sol";
import {RiggerPool} from "../src/addons/RiggerPool.sol";
import {BondMarket} from "../src/addons/BondMarket.sol";
import {KnotDesk} from "../src/addons/KnotDesk.sol";
import {ReserveStrategy} from "../src/addons/ReserveStrategy.sol";
import {YieldRouter} from "../src/addons/YieldRouter.sol";
import {TideHedge} from "../src/addons/TideHedge.sol";
import {LanternStake} from "../src/addons/LanternStake.sol";
import {AgentEquity} from "../src/addons/AgentEquity.sol";

/// MAINNET (chain 4663). Decision 2026-12-14: every add-on goes live at launch, next to the core. Deploys the
/// eight add-ons and the reserve strategy behind Yield routing, after Deploy, Configure and HandOver, from the
/// same deployer. They change no core contract, take no role and have no admin function: nothing here can move
/// lender funds or Lease balances (R4), and no cap can be raised later.
///
/// Caps are set in the spirit of docs/18 section 13 and sit at or under the core's own (vault 10,000 USDG, 2,500 per
/// deposit, 500 borrowed per Lease, Taut the highest tier). Tier floors are Taut (1) because Taut is the highest
/// tier a Lease can reach at launch. Tide Hedge lists eight Stock and ETF Tokens: it trades only while the stock
/// market is open, so crypto would sit idle there.
///
/// Reads deployments/4663.contracts.json (written by Deploy), the keeper from roles.keeper in
/// deployments/4663.json, and assets from deployments/config/4663.json. Env: DEPLOYER_PK. Prints
/// "ADDON <name> <address>" lines; VerifyAddons.s.sol checks the result.
contract DeployAddonsMainnet is Script {
    uint256 public constant MAINNET_CHAIN_ID = 4663;
    uint8 public constant TIER_FLOOR = 1;

    // Tranches: senior target coupon 4% a year, junior at least 20% of the total.
    uint256 public constant SENIOR_RATE_WAD = 0.04e18;
    uint16 public constant MIN_JUNIOR_BPS = 2000;
    uint256 public constant SENIOR_CAP = 4_000e6;
    uint256 public constant JUNIOR_CAP = 2_000e6;
    // Riggers
    uint256 public constant MAX_BACKING_PER_LEASE = 1_000e6;
    // Agent Bonds and Knot
    uint16 public constant BOND_COLLATERAL_BPS = 2000;
    uint256 public constant BOND_MAX_FACE = 1_000e6;
    uint16 public constant KNOT_MIN_COLLATERAL_BPS = 2500;
    uint256 public constant KNOT_MAX_LINE = 1_000e6;
    // Yield routing over the reserve strategy
    uint256 public constant RESERVE_RATE_WAD = 0.04e18;
    uint16 public constant ROUTER_MAX_STRATEGY_BPS = 5000;
    uint256 public constant ROUTER_LOW_UTIL = 0.5e18;
    uint256 public constant ROUTER_HIGH_UTIL = 0.8e18;
    uint256 public constant ROUTER_CAP = 2_500e6;
    // Lantern stake and Agent Equity
    uint256 public constant STAKE_MAX_PER_MEMBER = 1_000e6;
    uint256 public constant EQUITY_MAX_RAISE = 1_000e6;

    struct Core {
        AnchorVault vault;
        AtreidConfig config;
        LeaseRegistry leases;
        CreditRegistry credit;
        OracleRouter oracle;
        address insuranceFund;
        address keeper;
        address[] hedgeAssets;
    }

    struct Out {
        TrancheVault tranches;
        RiggerPool riggers;
        BondMarket bonds;
        KnotDesk knot;
        ReserveStrategy strategy;
        YieldRouter router;
        TideHedge hedge;
        LanternStake stake;
        AgentEquity equity;
    }

    function hedgeTickers() public pure returns (string[] memory t) {
        t = new string[](8);
        t[0] = "NVDA";
        t[1] = "TSLA";
        t[2] = "AAPL";
        t[3] = "MSFT";
        t[4] = "AMZN";
        t[5] = "META";
        t[6] = "SPY";
        t[7] = "QQQ";
    }

    function hedgeParams() public pure returns (TideHedge.Params memory) {
        return TideHedge.Params({
            maxLeverage: 3,
            feeBps: 10,
            spreadBps: 10,
            carryBps: 1000,
            maintBps: 500,
            liqFeeBps: 100,
            profitCapBps: 30_000,
            maxOiBps: 5000,
            lpCap: 2_500e6
        });
    }

    function run() external virtual returns (Out memory o) {
        _onlyMainnet();
        uint256 pk = vm.envUint("DEPLOYER_PK");
        Core memory c = readCore();
        vm.startBroadcast(pk);
        o = deploy(c);
        vm.stopBroadcast();
        check(c, o);
        console.log("ADDON TrancheVault", address(o.tranches));
        console.log("ADDON RiggerPool", address(o.riggers));
        console.log("ADDON BondMarket", address(o.bonds));
        console.log("ADDON KnotDesk", address(o.knot));
        console.log("ADDON ReserveStrategy", address(o.strategy));
        console.log("ADDON YieldRouter", address(o.router));
        console.log("ADDON TideHedge", address(o.hedge));
        console.log("ADDON LanternStake", address(o.stake));
        console.log("ADDON AgentEquity", address(o.equity));
    }

    /// Core addresses, the keeper and the hedge assets from the mainnet deployment files.
    function readCore() public view returns (Core memory c) {
        _onlyMainnet();
        string memory root = vm.projectRoot();
        string memory d = vm.readFile(string.concat(root, "/../deployments/4663.contracts.json"));
        string memory r = vm.readFile(string.concat(root, "/../deployments/4663.json"));
        string memory cfg = vm.readFile(string.concat(root, "/../deployments/config/4663.json"));
        require(vm.parseJsonUint(d, ".chainId") == MAINNET_CHAIN_ID, "DeployAddonsMainnet: wrong contracts file");
        require(vm.parseJsonUint(r, ".chainId") == MAINNET_CHAIN_ID, "DeployAddonsMainnet: wrong deployment file");
        c.vault = AnchorVault(vm.parseJsonAddress(d, ".contracts.AnchorVault"));
        c.config = AtreidConfig(vm.parseJsonAddress(d, ".contracts.AtreidConfig"));
        c.leases = LeaseRegistry(vm.parseJsonAddress(d, ".contracts.LeaseRegistry"));
        c.credit = CreditRegistry(vm.parseJsonAddress(d, ".contracts.CreditRegistry"));
        c.oracle = OracleRouter(vm.parseJsonAddress(d, ".contracts.OracleRouter"));
        c.insuranceFund = vm.parseJsonAddress(d, ".contracts.InsuranceFund");
        c.keeper = vm.parseJsonAddress(r, ".roles.keeper");
        address envKeeper = vm.envOr("KEEPER_ADDRESS", c.keeper);
        require(envKeeper == c.keeper, "DeployAddonsMainnet: KEEPER_ADDRESS differs from roles.keeper");
        c.hedgeAssets = resolveHedge(cfg);
    }

    /// The Tide Hedge tokens, by ticker, from a deployments/config JSON. Every ticker must be listed there.
    function resolveHedge(string memory cfg) public view returns (address[] memory out) {
        string[] memory want = hedgeTickers();
        out = new address[](want.length);
        for (uint256 k; k < want.length; ++k) {
            for (uint256 i; vm.keyExistsJson(cfg, string.concat(".assets[", vm.toString(i), "].token")); ++i) {
                string memory p = string.concat(".assets[", vm.toString(i), "]");
                if (keccak256(bytes(vm.parseJsonString(cfg, string.concat(p, ".ticker")))) == keccak256(bytes(want[k])))
                {
                    out[k] = vm.parseJsonAddress(cfg, string.concat(p, ".token"));
                    break;
                }
            }
            require(out[k] != address(0), string.concat("DeployAddonsMainnet: not listed: ", want[k]));
        }
    }

    function deploy(Core memory c) public returns (Out memory o) {
        _onlyMainnet();
        require(c.keeper != address(0), "DeployAddonsMainnet: no keeper");
        for (uint256 i; i < c.hedgeAssets.length; ++i) {
            (uint256 p,,) = c.oracle.getPrice(c.hedgeAssets[i]);
            require(p != 0, "DeployAddonsMainnet: hedge asset not priced");
        }
        IERC20 usdg = IERC20(c.vault.asset());
        o.tranches = new TrancheVault(c.vault, c.config, SENIOR_RATE_WAD, MIN_JUNIOR_BPS, SENIOR_CAP, JUNIOR_CAP);
        o.riggers = new RiggerPool(c.vault, c.leases, c.config, c.insuranceFund, c.keeper, MAX_BACKING_PER_LEASE);
        o.bonds = new BondMarket(c.leases, c.credit, c.config, usdg, TIER_FLOOR, BOND_COLLATERAL_BPS, BOND_MAX_FACE);
        o.knot = new KnotDesk(c.vault, c.leases, c.credit, c.config, TIER_FLOOR, KNOT_MIN_COLLATERAL_BPS, KNOT_MAX_LINE);
        o.strategy = new ReserveStrategy(usdg, RESERVE_RATE_WAD);
        o.router = new YieldRouter(
            c.vault,
            IERC4626(address(o.strategy)),
            c.config,
            ROUTER_MAX_STRATEGY_BPS,
            ROUTER_LOW_UTIL,
            ROUTER_HIGH_UTIL,
            ROUTER_CAP
        );
        o.hedge = new TideHedge(c.oracle, c.hedgeAssets, hedgeParams());
        o.stake = new LanternStake(c.leases, STAKE_MAX_PER_MEMBER);
        o.equity = new AgentEquity(c.leases, c.credit, TIER_FLOOR, EQUITY_MAX_RAISE);
    }

    /// Every add-on wired to this one core deployment with the caps above. Reverts on the first mismatch.
    function check(Core memory c, Out memory o) public view {
        address usdg = c.vault.asset();
        _eq(address(o.tranches.vault()), address(c.vault), "tranches.vault");
        _eq(address(o.tranches.config()), address(c.config), "tranches.config");
        require(
            o.tranches.seniorRateWad() == SENIOR_RATE_WAD && o.tranches.minJuniorBps() == MIN_JUNIOR_BPS,
            "tranches.rates"
        );
        require(o.tranches.seniorCap() == SENIOR_CAP && o.tranches.juniorCap() == JUNIOR_CAP, "tranches.caps");

        _eq(address(o.riggers.vault()), address(c.vault), "riggers.vault");
        _eq(address(o.riggers.leases()), address(c.leases), "riggers.leases");
        _eq(address(o.riggers.config()), address(c.config), "riggers.config");
        _eq(o.riggers.insuranceFund(), c.insuranceFund, "riggers.insuranceFund");
        _eq(o.riggers.reporter(), c.keeper, "riggers.reporter");
        require(o.riggers.maxBackingPerLease() == MAX_BACKING_PER_LEASE, "riggers.cap");

        _eq(address(o.bonds.leases()), address(c.leases), "bonds.leases");
        _eq(address(o.bonds.credit()), address(c.credit), "bonds.credit");
        _eq(address(o.bonds.config()), address(c.config), "bonds.config");
        _eq(address(o.bonds.usdg()), usdg, "bonds.usdg");
        require(o.bonds.minIssuerTier() == TIER_FLOOR && o.bonds.collateralBps() == BOND_COLLATERAL_BPS, "bonds.rules");
        require(o.bonds.maxFace() == BOND_MAX_FACE, "bonds.cap");

        _eq(address(o.knot.vault()), address(c.vault), "knot.vault");
        _eq(address(o.knot.leases()), address(c.leases), "knot.leases");
        _eq(address(o.knot.credit()), address(c.credit), "knot.credit");
        _eq(address(o.knot.config()), address(c.config), "knot.config");
        require(
            o.knot.minLenderTier() == TIER_FLOOR && o.knot.minCollateralBps() == KNOT_MIN_COLLATERAL_BPS, "knot.rules"
        );
        require(o.knot.maxLine() == KNOT_MAX_LINE, "knot.cap");

        _eq(o.strategy.asset(), usdg, "strategy.asset");
        require(o.strategy.rateWad() == RESERVE_RATE_WAD, "strategy.rate");
        _eq(address(o.router.vault()), address(c.vault), "router.vault");
        _eq(address(o.router.strategy()), address(o.strategy), "router.strategy");
        _eq(address(o.router.config()), address(c.config), "router.config");
        require(o.router.maxStrategyBps() == ROUTER_MAX_STRATEGY_BPS, "router.maxStrategy");
        require(o.router.lowUtilWad() == ROUTER_LOW_UTIL && o.router.highUtilWad() == ROUTER_HIGH_UTIL, "router.band");
        require(o.router.cap() == ROUTER_CAP, "router.cap");

        _eq(address(o.hedge.oracle()), address(c.oracle), "hedge.oracle");
        _eq(address(o.hedge.usdg()), usdg, "hedge.usdg");
        address[] memory h = o.hedge.assets();
        require(h.length == c.hedgeAssets.length, "hedge.assets");
        for (uint256 i; i < h.length; ++i) {
            _eq(h[i], c.hedgeAssets[i], "hedge.asset");
        }
        TideHedge.Params memory p = hedgeParams();
        require(o.hedge.maxLeverage() == p.maxLeverage && o.hedge.lpCap() == p.lpCap, "hedge.caps");
        require(o.hedge.maxOiBps() == p.maxOiBps && o.hedge.profitCapBps() == p.profitCapBps, "hedge.limits");
        require(o.hedge.maintBps() == p.maintBps && o.hedge.liqFeeBps() == p.liqFeeBps, "hedge.margins");
        require(
            o.hedge.feeBps() == p.feeBps && o.hedge.spreadBps() == p.spreadBps && o.hedge.carryBps() == p.carryBps,
            "hedge.costs"
        );

        _eq(address(o.stake.leases()), address(c.leases), "stake.leases");
        _eq(o.stake.insuranceFund(), c.insuranceFund, "stake.insuranceFund");
        require(o.stake.maxStakePerMember() == STAKE_MAX_PER_MEMBER, "stake.cap");

        _eq(address(o.equity.leases()), address(c.leases), "equity.leases");
        _eq(address(o.equity.credit()), address(c.credit), "equity.credit");
        require(o.equity.minTier() == TIER_FLOOR && o.equity.maxRaise() == EQUITY_MAX_RAISE, "equity.rules");
    }

    function _eq(address a, address b, string memory what) internal pure {
        require(a == b && a != address(0), string.concat("DeployAddonsMainnet: ", what));
    }

    function _onlyMainnet() internal view {
        require(block.chainid == MAINNET_CHAIN_ID, "DeployAddonsMainnet: mainnet 4663 only");
    }
}
