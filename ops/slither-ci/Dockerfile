FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl git ca-certificates && rm -rf /var/lib/apt/lists/*
ENV PATH=/root/.foundry/bin:$PATH
RUN curl -L https://foundry.paradigm.xyz | bash && /root/.foundry/bin/foundryup
RUN pip install --no-cache-dir slither-analyzer
COPY . /work
WORKDIR /work/contracts
CMD ["bash", "-c", "mkdir -p /out; { echo RUN $RAILWAY_DEPLOYMENT_ID; forge --version; slither --version; rm -rf src/verifiers src/veil/Poseidon2Split.sol; forge build --skip test script > /dev/null 2>&1; slither . --filter-paths 'lib/|test/|script/|verifiers/' --exclude-informational --exclude-optimization --json /out/slither.json; echo slither_exit=$?; echo '== DONE'; } > /out/log.txt 2>&1; cd /out && python -m http.server ${PORT:-8080}"]
