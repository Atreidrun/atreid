#!/bin/bash
# StormDesk and the storm verifier on testnet (docs/20, owner approval 2026-12-18). Never part of the mainnet deploy.
# Without DEPLOYER_PK it only reads the chain and simulates. With it, it aborts unless the chain is 46630 and the
# deployer nonce equals EXPECT_NONCE, so a restart can never deploy twice. Env: RPC, DEPLOYER_ADDRESS, EXPECT_NONCE,
# COMMIT, DEPLOYER_PK (never printed).
set -u
W=${WORK:-$(cd "$(dirname "$0")/../.." && pwd)}
cd "$W/contracts"
R="$RPC"
cid=$(cast chain-id --rpc-url "$R")
if [ "$cid" != 46630 ]; then echo "ABORT: chain $cid is not testnet"; exit 2; fi
n=$(cast nonce "$DEPLOYER_ADDRESS" --rpc-url "$R")
bal=$(cast balance "$DEPLOYER_ADDRESS" --rpc-url "$R"); gp=$(cast gas-price --rpc-url "$R")
echo "deployer nonce $n, balance $bal wei, gas price $gp wei, expected nonce ${EXPECT_NONCE:-unset}"
if [ -z "${DEPLOYER_PK:-}" ]; then
  echo "== simulate only"
  DEPLOYER_PK=1 forge script script/DeployStormDesk.s.sol --sig "runStorm()" --rpc-url "$R" > sim.log 2>&1 || { tail -30 sim.log; echo "FAIL simulate"; exit 4; }
  grep -E "ADDON |Estimated" sim.log
  echo "== DONE"; exit 0
fi
if [ "$n" != "${EXPECT_NONCE:-unset}" ]; then echo "ABORT: nonce differs, refusing to run again"; exit 3; fi
if [ "$(cast wallet address --private-key "$DEPLOYER_PK" | tr A-Z a-z)" != "$(echo "$DEPLOYER_ADDRESS" | tr A-Z a-z)" ]; then echo "ABORT: key is not the deployer's"; exit 3; fi
echo "== DeployStormDesk"
forge script script/DeployStormDesk.s.sol --sig "runStorm()" --rpc-url "$R" --broadcast --slow > storm.log 2>&1 || { tail -40 storm.log; echo "FAIL deploy"; exit 5; }
grep -E "ADDON |ONCHAIN EXECUTION COMPLETE|Total Paid" storm.log
unset DEPLOYER_PK
echo "== record"
node "$W/ops/scripts/record-stormdesk.mjs" "$W" || { echo "FAIL record"; exit 6; }
echo "== verifyDeployed"
forge script script/DeployStormDesk.s.sol --sig "verifyDeployed()" --rpc-url "$R" > vs.log 2>&1 || { tail -30 vs.log; echo "FAIL verify"; exit 7; }
grep "VerifyStormDesk" vs.log
J="$W/deployments/46630.addons.json"
V=$(node -p "require('$J').contracts.StormVerifier.address"); D=$(node -p "require('$J').contracts.StormDesk.address")
echo "week $(cast call "$D" 'weekNow()(uint64)' --rpc-url "$R"), fee $(cast call "$D" 'fee()(uint128)' --rpc-url "$R"), balance left $(cast balance "$DEPLOYER_ADDRESS" --rpc-url "$R")"
# The real proof of the repo, checked by the deployed verifier.
P=test/fixtures/proofs/storm
pi=$(od -An -v -tx1 $P/public_inputs | tr -d ' \n' | fold -w64 | sed 's/^/0x/' | paste -sd,)
echo "real proof onchain: $(cast call "$V" 'verify(bytes,bytes32[])(bool)' "0x$(od -An -v -tx1 $P/proof | tr -d ' \n')" "[$pi]" --rpc-url "$R")"
echo "== explorer"
E="--verifier blockscout --verifier-url https://explorer.testnet.chain.robinhood.com/api/ --chain 46630 --guess-constructor-args --rpc-url $R --watch"
forge verify-contract "$V" src/verifiers/storm.sol:HonkVerifier $E 2>&1 | tail -3
forge verify-contract "$D" src/agentlayer/StormDesk.sol:StormDesk $E 2>&1 | tail -3
echo "== DONE"
