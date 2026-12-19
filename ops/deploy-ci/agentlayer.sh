#!/bin/bash
# Agent layer on testnet (docs/19, decision 2026-12-15). Never part of the mainnet deploy. Deploys the seven
# agent layer contracts and the handshake verifier, checks their wiring with VerifyAgentLayer, and records them in
# deployments/46630.addons.json. Aborts unless the chain is 46630 and the deployer nonce equals EXPECT_NONCE, so a
# restart can never deploy twice. Env: RPC, DEPLOYER_PK (never printed), DEPLOYER_ADDRESS, EXPECT_NONCE. Prints no secrets.
set -u
W=${WORK:-$(cd "$(dirname "$0")/../.." && pwd)}
cd "$W/contracts"
R="$RPC"
cid=$(cast chain-id --rpc-url "$R")
if [ "$cid" != 46630 ]; then echo "ABORT: chain $cid is not testnet"; exit 2; fi
n=$(cast nonce "$DEPLOYER_ADDRESS" --rpc-url "$R")
echo "deployer nonce $n, expected ${EXPECT_NONCE:-unset}"
if [ "$n" != "${EXPECT_NONCE:-unset}" ]; then echo "ABORT: nonce differs, refusing to run again"; exit 3; fi
echo "== DeployAgentLayer"
forge script script/DeployAgentLayer.s.sol --rpc-url "$R" --broadcast --slow > agentlayer.log 2>&1 || { tail -40 agentlayer.log; echo "FAIL deploy"; exit 5; }
grep -E "ADDON |ONCHAIN EXECUTION COMPLETE|Total Paid" agentlayer.log
echo "== record"
node "$W/ops/scripts/record-agentlayer.mjs" "$W" || { echo "FAIL record"; exit 6; }
echo "== VerifyAgentLayer"
forge script script/VerifyAgentLayer.s.sol --rpc-url "$R" > verify-agentlayer.log 2>&1 || { tail -40 verify-agentlayer.log; echo "FAIL verify"; exit 7; }
grep -iE "pass|fail|mismatch" verify-agentlayer.log | tail -20
echo "== DONE"
