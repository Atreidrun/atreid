#!/bin/bash
mkdir -p /out; L=/out/log.txt
{
echo "RUN $RAILWAY_DEPLOYMENT_ID"; echo "== versions"; nargo --version; bb --version
echo "== nargo check"; nargo check --workspace; echo "check_exit=$?"
echo "== nargo test"; nargo test --workspace; echo "test_exit=$?"
echo "== nargo compile"; nargo compile --workspace; echo "compile_exit=$?"
mkdir -p /out/target /out/verifiers
for j in target/*.json; do
  c=$(basename "$j" .json); cp "$j" /out/target/
  echo "== bb $c"
  mkdir -p /out/vk/$c
  if bb write_vk -b "$j" -o /out/vk/$c -t evm 2>&1; then :; else bb write_vk -b "$j" -o /out/vk/$c --oracle_hash keccak 2>&1; fi
  bb write_solidity_verifier -k /out/vk/$c/vk -o /out/verifiers/$c.sol -t evm --optimized 2>&1 || bb write_solidity_verifier -k /out/vk/$c/vk -o /out/verifiers/$c.sol 2>&1
  echo "gates $c:"; bb gates -b "$j" 2>&1 | head -20
done
for c in lease_open fund trade claim borrow repay health withdraw tier operator reel lender_deposit lender_withdraw retire handshake storm treaty herd; do
  echo "== prove $c"
  nargo execute --package $c -p Prover_bad $c-bad > /tmp/bad.txt 2>&1; echo "bad_exit $c $?"; grep -m1 -iE "error|failed|assert" /tmp/bad.txt | sed "s/^/bad_reason $c: /"
  nargo execute --package $c $c-w; echo "execute_exit=$?"
  mkdir -p /out/proof/$c
  t0=$(date +%s%N)
  bb prove -b target/$c.json -w target/$c-w.gz -k /out/vk/$c/vk -o /out/proof/$c -t evm 2>&1; echo "prove_exit=$?"
  t1=$(date +%s%N); echo "prove_ms $c $(( (t1 - t0) / 1000000 ))"
  bb verify -p /out/proof/$c/proof -i /out/proof/$c/public_inputs -k /out/vk/$c/vk -t evm 2>&1; echo "verify_exit=$?"
  ls -la /out/proof/$c
done
echo "== scenario"
mkdir -p /out/scenario
while read -r id c; do c=${c%$'\r'} # a Windows checkout can pack CRLF
  [ -z "$id" ] && continue
  nargo execute --package $c -p Prover_$id $id-w > /tmp/sc.txt 2>&1; ex=$?
  [ $ex -ne 0 ] && grep -m2 -iE "error|failed" /tmp/sc.txt | sed "s/^/sc_err $id $c: /"
  mkdir -p /out/scenario/$id
  bb prove -b target/$c.json -w target/$id-w.gz -k /out/vk/$c/vk -o /out/scenario/$id -t evm > /dev/null 2>&1; pe=$?
  bb verify -p /out/scenario/$id/proof -i /out/scenario/$id/public_inputs -k /out/vk/$c/vk -t evm > /dev/null 2>&1; ve=$?
  echo "sc $id $c execute=$ex prove=$pe verify=$ve"
done < scenario.txt
echo "== DONE"
} 2>&1 | tee $L
cd /out && tar czf /out/artifacts.tgz target vk verifiers proof scenario log.txt
cd /out && python3 -m http.server ${PORT:-8080}
