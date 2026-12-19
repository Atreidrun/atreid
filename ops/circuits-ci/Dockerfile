FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates git bash python3 jq libc++1 && rm -rf /var/lib/apt/lists/*
ENV HOME=/root PATH=/root/.nargo/bin:/root/.bb:/root/.bb/bin:$PATH
RUN curl -L https://raw.githubusercontent.com/noir-lang/noirup/refs/heads/main/install | bash && /root/.nargo/bin/noirup -v 1.0.0
RUN curl -L https://raw.githubusercontent.com/AztecProtocol/aztec-packages/refs/heads/next/barretenberg/bbup/install | bash && (/root/.bb/bbup -v 5.3.0 || /root/.bb/bin/bbup -v 5.3.0)
COPY circuits /work
COPY run.sh /run.sh
WORKDIR /work
CMD ["bash", "/run.sh"]
