#!/bin/bash
# Verifies every deployed contract on the Robinhood testnet Blockscout, built with the same image as the deploy.
cd /work/contracts
V=https://explorer.testnet.chain.robinhood.com/api/
R=https://rpc.testnet.chain.robinhood.com
while read -r addr id; do
  [ -z "$addr" ] && continue
  for i in 1 2 3; do
    out=$(forge verify-contract "$addr" "$id" --verifier blockscout --verifier-url "$V" --chain 46630 --guess-constructor-args --rpc-url "$R" --watch 2>&1)
    echo "$out" | grep -qiE "error sending request|timed out" && { sleep 5; continue; }
    break
  done
  echo "$addr $id :: $(echo "$out" | grep -oE 'Pass - Verified|Contract successfully verified|already verified|Already Verified|Local bytecode doesn.t match|Error: .{0,100}' | head -2 | tr '\n' ' ')"
done < /work/verify-list.txt
echo "== VERIFY DONE"
