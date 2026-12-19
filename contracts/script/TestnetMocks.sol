// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// Testnet only (docs/13 section 3): stand-ins for Stock Tokens, Chainlink feeds and Uniswap, which do
/// not exist on Robinhood Chain testnet (Chainlink: "Robinhood Chain feeds are not available on testnet";
/// Uniswap lists Robinhood Chain mainnet only). Every name and symbol starts with MOCK_. Only the owner
/// (the keeper key) can mint or move prices, so nobody else can push testnet prices around.

abstract contract Owned {
    address public immutable owner;

    constructor(address o) {
        owner = o;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }
}

contract MockStockToken is ERC20, Owned {
    address public minter; // the mock router, so buys can be filled

    constructor(string memory ticker, address o)
        ERC20(string.concat("MOCK_", ticker), string.concat("MOCK_", ticker))
        Owned(o)
    {}

    function setMinter(address m) external onlyOwner {
        minter = m;
    }

    function mint(address to, uint256 amt) external {
        require(msg.sender == owner || msg.sender == minter, "not minter");
        _mint(to, amt);
    }
}

/// Chainlink AggregatorV3 shape, 8 decimals.
contract MockPriceFeed is Owned {
    uint8 public constant decimals = 8;
    string public description;
    int256 public answer;
    uint256 public updatedAt;

    constructor(string memory ticker, int256 a, address o) Owned(o) {
        description = string.concat("MOCK_", ticker, " / USD");
        (answer, updatedAt) = (a, block.timestamp);
    }

    function setAnswer(int256 a) external onlyOwner {
        (answer, updatedAt) = (a, block.timestamp);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

/// SwapRouter02 exactInputSingle shape (no deadline). Swaps at the mock feed price less a fixed spread.
/// Buys mint the MOCK_ token; sells pay real testnet USDG from the router's own balance.
contract MockSwapRouter02 is Owned {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    address public immutable usdg;
    uint256 public spreadBps = 30;
    mapping(address token => MockPriceFeed) public feedOf;

    constructor(address usdg_, address o) Owned(o) {
        usdg = usdg_;
    }

    function setFeed(address token, MockPriceFeed f) external onlyOwner {
        feedOf[token] = f;
    }

    function setSpread(uint256 bps) external onlyOwner {
        require(bps <= 1000, "spread");
        spreadBps = bps;
    }

    function exactInputSingle(ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        bool buy = p.tokenIn == usdg;
        address stock = buy ? p.tokenOut : p.tokenIn;
        MockPriceFeed f = feedOf[stock];
        require(address(f) != address(0), "no feed");
        uint256 price = uint256(f.answer()); // 8 decimals, USD per whole token
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        // USDG has 6 decimals and the MOCK_ tokens 18.
        out = buy ? Math.mulDiv(p.amountIn, 1e20, price) : Math.mulDiv(p.amountIn, price, 1e20);
        out = out * (10_000 - spreadBps) / 10_000;
        require(out >= p.amountOutMinimum, "Too little received");
        if (buy) MockStockToken(stock).mint(p.recipient, out);
        else IERC20(usdg).transfer(p.recipient, out);
    }
}
