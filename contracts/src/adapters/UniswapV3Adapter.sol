// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {RiskEngine} from "../RiskEngine.sol";
import {Errors} from "../libraries/Errors.sol";

/// Uniswap SwapRouter02 (IV3SwapRouter), the router Uniswap lists for Robinhood Chain
/// (developers.uniswap.org, Robinhood Chain Deployments, SwapRouter02 from swap-router-contracts 1.1.0).
/// Its exactInputSingle struct has no deadline field. Settlement is atomic, so none is needed.
interface ISwapRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// docs/04 section 9. Only BatchSettler can call it. Holds no tokens between calls.
contract UniswapV3Adapter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    ISwapRouter public immutable router;
    RiskEngine public immutable risk;
    address public immutable settler;
    address public immutable usdg;

    constructor(ISwapRouter router_, RiskEngine risk_, address settler_) {
        router = router_;
        risk = risk_;
        settler = settler_;
        usdg = risk_.usdg();
    }

    function swapExactIn(
        address tokenIn,
        address tokenOut,
        uint24 fee,
        uint256 amountIn,
        uint256 minOut,
        address recipient
    ) external nonReentrant returns (uint256 out) {
        if (msg.sender != settler) revert Errors.NotSettler();
        address stock;
        if (tokenIn == usdg) stock = tokenOut;
        else if (tokenOut == usdg) stock = tokenIn;
        else revert Errors.PairNotAllowed(tokenIn, tokenOut);
        if (!risk.listed(stock)) revert Errors.AssetNotListed(stock);
        (,,,,,,,, uint24 poolFee,) = risk.params(stock);
        if (fee != poolFee) revert Errors.PairNotAllowed(tokenIn, tokenOut);

        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenIn).forceApprove(address(router), amountIn);
        out = router.exactInputSingle(
            ISwapRouter.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: fee,
                recipient: recipient,
                amountIn: amountIn,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        );
        IERC20(tokenIn).forceApprove(address(router), 0);
        if (out < minOut) revert Errors.SlippageTooHigh(out, minOut);
    }
}
