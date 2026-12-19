#!/bin/bash
# Blockscout API v2 standard-input verification, which answers synchronously with the real reason.
cd /work/contracts
B=https://explorer.testnet.chain.robinhood.com
SOLC=$(ls -d /root/.svm/0.8.37/solc-0.8.37 2>/dev/null || ls /root/.svm/*/solc-* | head -1)
CV="v$($SOLC --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\+commit\.[0-9a-f]+')"
echo "compiler $CV"
while read -r addr id; do
  [ -z "$addr" ] && continue
  name=${id##*:}
  forge verify-contract "$addr" "$id" --chain 46630 --guess-constructor-args --rpc-url https://rpc.testnet.chain.robinhood.com --show-standard-json-input > /tmp/in.json 2>/tmp/err.txt || { echo "== $addr $id :: json failed: $(tail -2 /tmp/err.txt)"; continue; }
  args=$(forge verify-contract "$addr" "$id" --chain 46630 --guess-constructor-args --rpc-url https://rpc.testnet.chain.robinhood.com --verifier blockscout --verifier-url $B/api/ --show-standard-json-input 2>&1 >/dev/null | grep -oE 'constructor arguments: [0-9a-f]+' | awk '{print $3}')
  r=$(curl -s -m 120 -X POST "$B/api/v2/smart-contracts/$addr/verification/via/standard-input" \
      -F "compiler_version=$CV" -F "contract_name=$name" -F "files[0]=@/tmp/in.json;type=application/json" \
      -F "autodetect_constructor_args=true" -F "constructor_args=$args" -F "license_type=busl_1_1")
  echo "== $addr $id :: $r"
done < /work/verify-list.txt
echo "== VERIFY2 DONE"
