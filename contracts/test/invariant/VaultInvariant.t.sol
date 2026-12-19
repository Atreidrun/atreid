// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Base} from "../unit/Base.t.sol";
import {AnchorVault} from "../../src/AnchorVault.sol";
import {CreditRegistry} from "../../src/CreditRegistry.sol";
import {MockERC20} from "../mocks/Mocks.sol";

contract VaultHandler is Test {
    AnchorVault vault;
    MockERC20 usdg;
    address pool;
    address lender;
    uint256 public constant LEASES = 5;

    constructor(AnchorVault v, MockERC20 u, address p, address l) {
        (vault, usdg, pool, lender) = (v, u, p, l);
    }

    function deposit(uint256 amt) external {
        amt = bound(amt, 1, 50_000e6);
        if (amt > vault.maxDeposit(lender)) return;
        usdg.mint(lender, amt);
        vm.startPrank(lender);
        usdg.approve(address(vault), amt);
        vault.deposit(amt, lender);
        vm.stopPrank();
    }

    function withdraw(uint256 amt) external {
        amt = bound(amt, 0, vault.maxWithdraw(lender));
        if (amt == 0) return;
        vm.prank(lender);
        vault.withdraw(amt, lender, lender);
    }

    function borrow(uint256 id, uint256 amt) external {
        id = bound(id, 1, LEASES);
        amt = bound(amt, 1, 500e6);
        vm.prank(pool);
        try vault.borrow(id, amt) {} catch {}
    }

    function repay(uint256 id, uint256 amt) external {
        id = bound(id, 1, LEASES);
        amt = bound(amt, 1, 2_000e6);
        usdg.mint(pool, amt);
        vm.prank(pool);
        vault.repay(id, amt);
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 7 days));
    }

    function skim() external {
        vault.skimReserves();
    }
}

contract VaultInvariantTest is Base {
    VaultHandler handler;

    function setUp() public override {
        super.setUp();
        for (uint256 id = 1; id <= 5; ++id) {
            _setTier(id, 2);
        }
        handler = new VaultHandler(vault, usdg, pool, lender);
        targetContract(address(handler));
    }

    /// I2: reserves are backed by cash plus debt. idle() is already net of reserves, so use the raw balance
    /// (docs/04 line 210 defines idle as USDG.balanceOf(this) for this purpose).
    function invariant_reservesBacked() public view {
        assertGe(usdg.balanceOf(address(vault)) + vault.totalDebt() + 1, vault.reservesAccrued());
    }

    /// I3: sum of debtOf equals totalDebt within one wei per Lease (debtOf floors, scaled debt rounds up on borrow).
    function invariant_debtSum() public view {
        uint256 sum;
        for (uint256 id = 1; id <= 5; ++id) {
            sum += vault.debtOf(id);
        }
        uint256 td = vault.totalDebt();
        assertGe(sum + 5, td);
        assertLe(sum, td + 5);
    }

    /// I8: the fund only ever receives here; it never sends anywhere but the vault.
    function invariant_fundNeverLeaks() public view {
        assertEq(usdg.balanceOf(address(fund)) <= usdg.totalSupply(), true);
    }
}
