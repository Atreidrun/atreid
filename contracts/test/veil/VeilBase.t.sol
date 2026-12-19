// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {OracleRouter} from "../../src/OracleRouter.sol";
import {CreditRegistry} from "../../src/CreditRegistry.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";
import {AnchorVault} from "../../src/AnchorVault.sol";
import {InsuranceFund} from "../../src/InsuranceFund.sol";
import {UniswapV3Adapter, ISwapRouter} from "../../src/adapters/UniswapV3Adapter.sol";
import {PriceEpochs} from "../../src/veil/PriceEpochs.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";
import {LanternRegistry} from "../../src/veil/LanternRegistry.sol";
import {BatchSettler} from "../../src/veil/BatchSettler.sol";
import {NoteTree} from "../../src/veil/NoteTree.sol";
import {IPoseidon2} from "poseidon2-evm/IPoseidon2.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {MockERC20, MockAggregator, MockSwapRouter} from "../mocks/Mocks.sol";
import {MockVerifier} from "../mocks/MockVerifier.sol";

/// Full Veil system with mock verifiers. Addresses that depend on each other are precomputed.
abstract contract VeilBase is Test {
    address admin = makeAddr("admin");
    address guardian = makeAddr("guardian");
    address owner = makeAddr("owner");
    address lender = makeAddr("lender");
    address reeler = makeAddr("reeler");

    AtreidConfig config;
    MarketCalendar calendar;
    OracleRouter oracle;
    RiskEngine risk;
    CreditRegistry credit;
    InsuranceFund fund;
    AnchorVault vault;
    PriceEpochs epochs;
    LanternRegistry lantern;
    LeaseRegistry leases;
    UniswapV3Adapter adapter;
    BatchSettler settler;
    ShieldedPool pool;
    NoteTree tree;
    IPoseidon2 hasher;
    MockERC20 usdg;
    MockERC20 nvda;
    MockAggregator nvdaFeed;
    MockSwapRouter router;
    MockVerifier verifier;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        usdg = new MockERC20("Global Dollar", "USDG", 6);
        nvda = new MockERC20("MOCK_NVDA", "NVDA", 18);
        nvdaFeed = new MockAggregator(8, "NVDA / USD", 180e8);
        router = new MockSwapRouter();
        verifier = new MockVerifier();

        config = new AtreidConfig(admin);
        vm.startPrank(admin);
        config.grantRole(config.GUARDIAN_ROLE(), guardian);
        vm.stopPrank();
        calendar = new MarketCalendar(config);
        oracle = new OracleRouter(config, calendar, address(usdg));
        risk = new RiskEngine(
            config, calendar, address(usdg), RiskEngine.GlobalParams(3000, 100, 5000, 1.05e18, 10e18, 7200, 2000)
        );
        vm.startPrank(admin);
        oracle.setFeed(address(nvda), OracleRouter.FeedConfig(address(nvdaFeed), 0, bytes4(0), 0, 3600, 3 days, false));
        risk.listAsset(address(nvda), RiskEngine.AssetParams(true, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 2500e18));
        vm.stopPrank();

        _beforeDeploy();
        hasher = IPoseidon2(
            deployCode(
                "Poseidon2Split.sol:Poseidon2Hasher", abi.encode(deployCode("Poseidon2Split.sol:Poseidon2FirstHalf"))
            )
        );
        uint64 n = vm.getNonce(address(this));
        address aVault = vm.computeCreateAddress(address(this), n + 2);
        address aLeases = vm.computeCreateAddress(address(this), n + 5);
        address aSettler = vm.computeCreateAddress(address(this), n + 7);
        address aPool = vm.computeCreateAddress(address(this), n + 9);

        credit = new CreditRegistry(config, aPool, aLeases); // n
        fund = new InsuranceFund(IERC20(address(usdg)), aVault); // n+1
        vault = new AnchorVault( // n+2
            IERC20(address(usdg)),
            AnchorVault.Init(
                config,
                credit,
                aPool,
                address(fund),
                AnchorVault.RateModel(0.02e18, 0.08e18, 1e18, 0.8e18),
                1000,
                10_000e6,
                2_500e6
            )
        );
        epochs = new PriceEpochs(oracle, risk, calendar, 300); // n+3
        lantern = new LanternRegistry(config, aLeases); // n+4
        leases = new LeaseRegistry(LeaseRegistry.Init(config, calendar, credit, vault, epochs, lantern, aPool)); // n+5
        adapter = new UniswapV3Adapter(ISwapRouter(address(router)), risk, aSettler); // n+6
        settler = new BatchSettler(risk, oracle, adapter, aPool, 60, 5_000e18); // n+7

        bytes32[13] memory ids = [
            bytes32("lease_open"),
            "fund",
            "trade",
            "claim",
            "borrow",
            "repay",
            "health",
            "withdraw",
            "tier",
            "operator",
            "reel",
            "lender_withdraw",
            "retire"
        ];
        bytes32[] memory circuits = new bytes32[](13);
        IVerifier[] memory vs = new IVerifier[](13);
        for (uint256 i; i < 13; ++i) {
            circuits[i] = ids[i];
            vs[i] = _verifierFor(ids[i]);
        }
        tree = new NoteTree(aPool, hasher); // n+8
        pool = new ShieldedPool( // n+9
            ShieldedPool.Deps(config, risk, credit, vault, epochs, leases, lantern, settler, tree, 300),
            circuits,
            vs
        );
        assertEq(address(pool), aPool);
        assertEq(address(leases), aLeases);
        assertEq(address(settler), aSettler);

        vm.startPrank(admin);
        credit.setTier(1, CreditRegistry.TierConfig(500e6, 400));
        credit.setMaxReachableTier(1);
        LanternRegistry.Member[5] memory ms;
        for (uint256 i; i < 5; ++i) {
            ms[i] = LanternRegistry.Member(makeAddr(string.concat("lantern", vm.toString(i))), i + 1, i + 2);
        }
        (uint256 lx, uint256 ly) = _lanternPub();
        lantern.genesis(lx, ly, ms, bytes32("evidence"));
        vm.stopPrank();

        usdg.mint(lender, 10_000e6);
        vm.startPrank(lender);
        usdg.approve(address(vault), type(uint256).max);
        vault.deposit(2_000e6, lender);
        vm.stopPrank();
    }

    /// Runs before any address prediction, so contracts deployed here do not shift nonces.
    function _beforeDeploy() internal virtual {}

    /// Verifier for each circuit. Mocked by default; real proof tests return the bb verifiers.
    function _verifierFor(bytes32) internal virtual returns (IVerifier) {
        return verifier;
    }

    /// Lantern public key used at genesis. Real proof tests override it with the key the proof was made for.
    function _lanternPub() internal view virtual returns (uint256, uint256) {
        return (1, 2);
    }

    function _open() internal returns (uint256 id) {
        ShieldedPool.OpenArgs memory a;
        a.owner = owner;
        a.ownerKeyHash = 11;
        a.operatorKeyHash = 22;
        a.leaseKeyHash = 33;
        a.viewKeyHash = 44;
        a.commitment = 1000;
        id = pool.openLease(a, hex"01");
    }

    function _args(uint256 id, uint256 nullifier, uint256 commitment)
        internal
        view
        returns (ShieldedPool.LeaseArgs memory a)
    {
        a.leaseId = id;
        a.root = pool.root();
        a.nullifier = nullifier;
        a.newCommitment = commitment;
        a.priceEpoch = epochs.current();
    }

    function _fund(uint256 amount, uint256 nullifier, uint256 commitment) internal {
        usdg.mint(owner, amount);
        vm.startPrank(owner);
        usdg.approve(address(pool), amount);
        pool.fund(amount, pool.root(), nullifier, commitment, "", hex"01");
        vm.stopPrank();
    }
}
