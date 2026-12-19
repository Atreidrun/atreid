#!/bin/bash
# Mainnet gas estimate (docs/13 section 7 point 4): simulates Deploy and Configure on a mainnet fork.
# Nothing is broadcast. Uses anvil's public test key 0: the gas does not depend on which key deploys.
cd /work/contracts
export DEPLOYER_PK=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
export USDG=0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168
export UNISWAP_V3_SWAP_ROUTER=0xcaf681a66d020601342297493863e78c959e5cb2
export TIMELOCK_MIN_DELAY=172800
R=https://rpc.mainnet.chain.robinhood.com
echo "mainnet gas price: $(cast gas-price --rpc-url $R) wei"
for s in Deploy Configure; do
  echo "== $s"
  forge script script/$s.s.sol --rpc-url $R 2>&1 | grep -E "Estimated gas price|Estimated total gas used|Estimated amount required|Error|revert" | head -6
done
echo "== DRYRUN DONE"
