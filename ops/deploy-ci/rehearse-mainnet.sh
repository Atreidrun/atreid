#!/bin/bash
# Go-live rehearsal on a mainnet fork (docs/13 section 5). Refuses anything but an anvil fork: the RPC
# must answer anvil_nodeInfo. Gives the deployer (anvil's public test key 0), the keeper and the Lantern gas accounts
# fork ETH, then runs the real mainnet job, run-mainnet.sh, unchanged.
set -u
cast rpc anvil_nodeInfo --rpc-url "$RPC" > /dev/null 2>&1 || { echo "ABORT: $RPC is not an anvil fork"; exit 2; }
for a in $DEPLOYER_ADDRESS $KEEPER_ADDRESS ${FUND_ADDRESSES//,/ }; do
  cast rpc anvil_setBalance "$a" 0x8AC7230489E80000 --rpc-url "$RPC" > /dev/null && echo "fork ETH for $a"
done
export EXPECT_NONCE=$(cast nonce "$DEPLOYER_ADDRESS" --rpc-url "$RPC")
bash /work/run-mainnet.sh
