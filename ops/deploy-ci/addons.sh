#!/bin/bash
# Testnet add-ons and "More markets" mocks (decision 2026-12-11). Never part of the mainnet deploy (run.sh).
# STEP=addons deploys TrancheVault and RiggerPool; STEP=markets deploys the 21 MOCK_ tokens and feeds and writes the
# new deployments/config/46630.json. Aborts unless the chain is 46630 and the deployer nonce equals EXPECT_NONCE,
# so a restart can never deploy twice. Prints no secrets.
set -u
W=${WORK:-/work}
cd "$W/contracts"
R="$RPC"
cid=$(cast chain-id --rpc-url "$R")
if [ "$cid" != 46630 ]; then echo "ABORT: chain $cid is not testnet"; exit 2; fi
n=$(cast nonce "$DEPLOYER_ADDRESS" --rpc-url "$R")
echo "deployer nonce $n, expected ${EXPECT_NONCE:-unset}"
if [ "$n" != "${EXPECT_NONCE:-unset}" ]; then echo "ABORT: nonce differs, refusing to run again"; exit 3; fi
fs() { forge script "$1" --rpc-url "$R" --broadcast --slow; }
case "${STEP:-}" in
  addons)
    echo "== DeployAddons"
    fs script/DeployAddons.s.sol > addons.log 2>&1 || { tail -40 addons.log; echo "FAIL addons"; exit 5; }
    grep -E "ADDON |ONCHAIN EXECUTION COMPLETE|Total Paid" addons.log
    ;;
  markets)
    echo "== TestnetMoreMarkets"
    fs script/TestnetMoreMarkets.s.sol > markets.log 2>&1 || { tail -40 markets.log; echo "FAIL markets"; exit 5; }
    grep -E "MOCK_|ONCHAIN EXECUTION COMPLETE|Total Paid" markets.log
    python3 - "$W" <<'PY'
import json, re, sys
w = sys.argv[1]
p = f"{w}/deployments/config/46630.json"
cfg = json.load(open(p))
etf = {"SPY", "QQQ"}
for line in open(f"{w}/contracts/markets.log"):
    m = re.search(r"MOCK_([A-Z]+) (0x[0-9a-fA-F]{40}) (0x[0-9a-fA-F]{40})", line)
    if not m or any(a["ticker"] == f"MOCK_{m.group(1)}" for a in cfg["assets"]):
        continue
    cfg["assets"].append({"ticker": f"MOCK_{m.group(1)}", "token": m.group(2), "feed": m.group(3), "indexEtf": m.group(1) in etf,
        "poolFee": 3000, "heartbeatOpen": 3600, "heartbeatClosed": 259200, "multiplierMode": 0,
        "multiplierSelector": "0x" + "0" * 64, "multiplierDecimals": 0})
json.dump(cfg, open(p, "w"), indent=2)
print("config assets", len(cfg["assets"]))
PY
    cat "$W/deployments/config/46630.json"
    ;;
  *) echo "ABORT: STEP must be addons or markets"; exit 4 ;;
esac
echo "deployer balance after: $(cast balance "$DEPLOYER_ADDRESS" --ether --rpc-url "$R")"
echo "== DONE"
