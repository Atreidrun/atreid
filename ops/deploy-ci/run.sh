#!/bin/bash
# Testnet deploy job (docs/13 section 3 steps 1 and 3 to 7). Runs once: aborts unless the deployer
# nonce equals EXPECT_NONCE, so a restart can never deploy twice. Prints no secrets.
set -u
W=${WORK:-/work}
cd "$W/contracts"
R="$RPC"
fs() { forge script "$1" --rpc-url "$R" --broadcast --slow; }
n=$(cast nonce "$DEPLOYER_ADDRESS" --rpc-url "$R")
echo "deployer nonce $n, expected ${EXPECT_NONCE:-0}"
if [ "$n" != "${EXPECT_NONCE:-0}" ]; then echo "ABORT: nonce differs, refusing to deploy again"; exit 3; fi
echo "== seed"; fs script/SeedTestnet.s.sol > seed.log 2>&1 || { tail -30 seed.log; echo "FAIL seed"; exit 4; }
grep -E "MOCK_" seed.log
router=$(grep -oE "MOCK_ROUTER 0x[0-9a-fA-F]{40}" seed.log | awk '{print $2}')
{
  echo '{ "assets": ['
  first=1
  grep -oE "MOCK_(NVDA|TSLA|AAPL) 0x[0-9a-fA-F]{40} 0x[0-9a-fA-F]{40}" seed.log | while read -r t tok feed; do
    [ $first -eq 0 ] && echo ","
    first=0
    printf '  { "ticker": "%s", "token": "%s", "feed": "%s", "indexEtf": false, "poolFee": 3000, "heartbeatOpen": 3600, "heartbeatClosed": 259200, "multiplierMode": 0, "multiplierSelector": "0x0000000000000000000000000000000000000000000000000000000000000000", "multiplierDecimals": 0 }' "$t" "$tok" "$feed"
  done
  echo ''
  echo '], "mockRouter": "'"$router"'" }'
} > "$W/deployments/config/46630.json"
cat "$W/deployments/config/46630.json"
export UNISWAP_V3_SWAP_ROUTER="$router"
# block.number on Arbitrum Orbit is the L1 block; the indexer needs the L2 block of the deploy, from the receipts.
fix_block() {
  python3 - "$W" <<'PY'
import json, sys, glob
w = sys.argv[1]
r = json.load(open(glob.glob(f"{w}/contracts/broadcast/Deploy.s.sol/*/run-latest.json")[0]))
b = min(int(x["blockNumber"], 16) for x in r["receipts"])
p = glob.glob(f"{w}/deployments/*.contracts.json")
for f in p:
    j = json.load(open(f)); j["deployBlock"] = b; json.dump(j, open(f, "w"), indent=2)
print("deployBlock (L2)", b)
PY
}
for s in Deploy LanternGenesis Configure HandOver; do
  echo "== $s"; fs "script/$s.s.sol" > "$s.log" 2>&1 || { tail -40 "$s.log"; echo "FAIL $s"; exit 5; }
  grep -E "timelock|Lantern genesis|ONCHAIN EXECUTION COMPLETE|Total Paid" "$s.log" | head -5
  [ "$s" = Deploy ] && fix_block
done
echo "== VerifyRoles"; forge script script/VerifyRoles.s.sol --rpc-url "$R" 2>&1 | grep -E "VerifyRoles|Error|revert"
echo "== VerifyConfig"; forge script script/VerifyConfig.s.sol --rpc-url "$R" 2>&1 | grep -E "VerifyConfig|Error|revert"
echo "deployer balance after: $(cast balance "$DEPLOYER_ADDRESS" --ether --rpc-url "$R")"
echo "== DONE"
