#!/bin/bash
# Mainnet add-ons (decision 2026-12-14: every add-on goes live at launch). Runs after the core job
# (run-mainnet.sh) with the same deployer: DeployAddonsMainnet deploys the eight add-ons and the reserve strategy
# with the caps in that script, this job writes deployments/4663.addons.json from the receipts, and VerifyAddons
# must pass. The add-ons take no role and change no core contract. Aborts unless the chain is 4663, the core is
# deployed and the add-ons are not, so a restart never deploys twice. Prints no secrets.
# Env: RPC, DEPLOYER_PK (job only), DEPLOYER_ADDRESS, KEEPER_ADDRESS.
set -u
W=${WORK:-/work}
cd "$W/contracts"
R="$RPC"
chain=$(cast chain-id --rpc-url "$R")
[ "$chain" = 4663 ] || { echo "ABORT: chain $chain is not Robinhood Chain mainnet (4663)"; exit 2; }
[ -f "$W/deployments/4663.contracts.json" ] || { echo "ABORT: deployments/4663.contracts.json is missing: run the core job first"; exit 2; }
[ -f "$W/deployments/4663.addons.json" ] && { echo "ABORT: deployments/4663.addons.json exists, the add-ons were deployed already"; exit 3; }
echo "deployer balance before add-ons: $(cast balance "$DEPLOYER_ADDRESS" --ether --rpc-url "$R") ETH"
echo "== DeployAddonsMainnet"
forge script script/DeployAddonsMainnet.s.sol --rpc-url "$R" --broadcast --slow > addons-mainnet.log 2>&1 || { tail -40 addons-mainnet.log; echo "FAIL DeployAddonsMainnet"; exit 5; }
grep -E "ADDON |ONCHAIN EXECUTION COMPLETE" addons-mainnet.log
python3 - "$W" <<'PY'
import json, subprocess, sys
w = sys.argv[1]
r = json.load(open(f"{w}/contracts/broadcast/DeployAddonsMainnet.s.sol/4663/run-latest.json"))
rec = {x["transactionHash"]: x for x in r["receipts"]}
out = {}
for t in r["transactions"]:
    if t.get("transactionType") != "CREATE":
        continue
    x = rec[t["hash"]]
    out[t["contractName"]] = {"address": t["contractAddress"], "tx": t["hash"], "block": int(x["blockNumber"], 16), "gasUsed": int(x["gasUsed"], 16)}
commit = subprocess.run(["git", "-C", w, "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip() or None
doc = {
    "chainId": 4663,
    "note": "Add-ons on mainnet (decision 2026-12-14). Separate contracts with no owner, role or upgrade path; no core contract was changed. Caps in contracts/script/DeployAddonsMainnet.s.sol.",
    "deployer": r["transactions"][0]["transaction"]["from"],
    "commit": commit,
    "contracts": out,
}
json.dump(doc, open(f"{w}/deployments/4663.addons.json", "w"), indent=2)
g = [v["gasUsed"] for v in out.values()]
print(f"  DeployAddonsMainnet: {len(g)} contracts, {sum(g):,} gas, largest {max(g):,}")
print("ADDONS_JSON " + json.dumps({k: v["address"] for k, v in out.items() if k != "ReserveStrategy"}, separators=(",", ":")))
PY
echo "== VerifyAddons"; va=$(forge script script/VerifyAddons.s.sol --rpc-url "$R" 2>&1); echo "$va" | grep -E "VerifyAddons|Error|revert"
echo "$va" | grep -q "VerifyAddons: pass" || { echo "$va" | tail -40; echo "FAIL VerifyAddons"; exit 6; }
echo "deployer balance after add-ons: $(cast balance "$DEPLOYER_ADDRESS" --ether --rpc-url "$R") ETH"
echo "== ADDONS DONE"
