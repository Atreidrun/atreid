// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract MockERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) {
        _dec = d;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amt) external {
        _mint(to, amt);
    }
}

contract MockAggregator {
    uint8 public decimals;
    string public description;
    int256 public answer;
    uint256 public updatedAt;
    bool public reverts;

    constructor(uint8 d, string memory desc, int256 a) {
        decimals = d;
        description = desc;
        answer = a;
        updatedAt = block.timestamp;
    }

    function set(int256 a, uint256 u) external {
        answer = a;
        updatedAt = u;
    }

    function setReverts(bool r) external {
        reverts = r;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        require(!reverts, "feed down");
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

/// Swaps at a fixed rate: out = amountIn * num / den. Pre-funded with tokenOut.
contract MockSwapRouter {
    uint256 public num = 1;
    uint256 public den = 1;

    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function setRate(uint256 n, uint256 d) external {
        num = n;
        den = d;
    }

    function exactInputSingle(ExactInputSingleParams calldata p) external returns (uint256 out) {
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        out = p.amountIn * num / den;
        require(out >= p.amountOutMinimum, "slippage");
        IERC20(p.tokenOut).transfer(p.recipient, out);
    }
}
