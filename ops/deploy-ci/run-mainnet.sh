#!/bin/bash
# Mainnet deploy job (docs/13 section 8): the docs/13 section 3 steps without mocks, on chain 4663, from
# deployments/config/4663.json and deployments/config/4663.lantern.json (written by lantern-genesis-mainnet.ts).
# Runs once: aborts unless the chain is 4663 and the deployer nonce equals EXPECT_NONCE, so a restart never
# deploys twice. Fails unless VerifyRoles and VerifyConfig pass. Then deploys the add-ons (addons-mainnet.sh), which
# must pass VerifyAddons. Prints no secrets.
# Env: RPC, DEPLOYER_PK (job only, removed after), DEPLOYER_ADDRESS, KEEPER_ADDRESS, ATREID_ADMIN_ADDRESS,
#      ATREID_GUARDIAN_ADDRESS, USDG, UNISWAP_V3_SWAP_ROUTER, EXPECT_NONCE. TIMELOCK_MIN_DELAY is fixed at 48 hours.
# Rehearse it first on an anvil fork of mainnet (anvil --fork-url <mainnet RPC> --chain-id 4663) with anvil's public test key.
set -u
W=${WORK:-/work}
cd "$W/contracts"
R="$RPC"
export TIMELOCK_MIN_DELAY=172800
chain=$(cast chain-id --rpc-url "$R")
[ "$chain" = 4663 ] || { echo "ABORT: chain $chain is not Robinhood Chain mainnet (4663)"; exit 2; }
[ -f "$W/deployments/config/4663.json" ] && [ -f "$W/deployments/config/4663.lantern.json" ] || { echo "ABORT: deployments/config/4663.json and 4663.lantern.json are both needed"; exit 2; }
[ -f "$W/deployments/4663.contracts.json" ] && { echo "ABORT: deployments/4663.contracts.json exists, mainnet was deployed already"; exit 3; }
n=$(cast nonce "$DEPLOYER_ADDRESS" --rpc-url "$R")
echo "chain $chain, deployer nonce $n, expected ${EXPECT_NONCE:-0}, balance $(cast balance "$DEPLOYER_ADDRESS" --ether --rpc-url "$R") ETH"
if [ "$n" != "${EXPECT_NONCE:-0}" ]; then echo "ABORT: nonce differs, refusing to deploy again"; exit 3; fi
fs() { forge script "$1" --rpc-url "$R" --broadcast --slow; }
# block.number on Arbitrum Orbit is the L1 block; the indexer needs the L2 block of the deploy, from the receipts.
fix_block() {
  python3 - "$W" <<'PY'
import json, sys
w = sys.argv[1]
r = json.load(open(f"{w}/contracts/broadcast/Deploy.s.sol/4663/run-latest.json"))
b = min(int(x["blockNumber"], 16) for x in r["receipts"])
f = f"{w}/deployments/4663.contracts.json"
j = json.load(open(f)); j["deployBlock"] = b; json.dump(j, open(f, "w"), indent=2)
print("deployBlock (L2)", b)
PY
}
gas() { python3 - "$1" <<'PY'
import json, sys
r = json.load(open(f"broadcast/{sys.argv[1]}.s.sol/4663/run-latest.json"))
g = [int(x["gasUsed"], 16) for x in r["receipts"]]
print(f"  {sys.argv[1]}: {len(g)} transactions, {sum(g):,} gas, largest {max(g):,}")
PY
}
for s in Deploy LanternGenesis Configure HandOver; do
  echo "== $s"; fs "script/$s.s.sol" > "$s.log" 2>&1 || { tail -40 "$s.log"; echo "FAIL $s"; exit 5; }
  grep -E "timelock|Lantern genesis|ONCHAIN EXECUTION COMPLETE" "$s.log" | head -4
  gas "$s"
  [ "$s" = Deploy ] && fix_block
done
echo "== VerifyRoles"; vr=$(forge script script/VerifyRoles.s.sol --rpc-url "$R" 2>&1); echo "$vr" | grep -E "VerifyRoles|Error|revert"
echo "$vr" | grep -q "VerifyRoles: pass" || { echo "FAIL VerifyRoles"; exit 6; }
echo "== VerifyConfig"; vc=$(forge script script/VerifyConfig.s.sol --rpc-url "$R" 2>&1); echo "$vc" | grep -E "VerifyConfig|Error|revert"
echo "$vc" | grep -q "VerifyConfig: pass" || { echo "FAIL VerifyConfig"; exit 6; }
echo "deployer balance after: $(cast balance "$DEPLOYER_ADDRESS" --ether --rpc-url "$R") ETH"
# The add-ons, from the same deployer (decision 2026-12-14). A failure here leaves the core deployed and handed
# over; rerun the add-ons alone with MODE=mainnet-addons.
bash "$W/addons-mainnet.sh" || { echo "FAIL add-ons (core is deployed; rerun with MODE=mainnet-addons)"; exit 7; }
echo "== DONE"
