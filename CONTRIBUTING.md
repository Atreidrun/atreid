# Contributing

## Before you start

Open an issue first for anything larger than a fix. Changes to the core contracts or circuits need a written case, because a new circuit means a new verifier and a new review.

Read [`docs/principles.md`](docs/principles.md). It is short and it decides most review questions.

## Set up

```bash
git clone --recurse-submodules https://github.com/Atreidrun/atreid.git
pnpm install && pnpm build
```

| Tool | Version |
|---|---|
| Node.js | 24 |
| pnpm | 12, pinned in `package.json` |
| Foundry | current stable, solc 0.8.39 |
| Noir and bb | 1.0.0 and 5.3.0, as in `ops/circuits-ci` |

## Checks

```bash
pnpm test && pnpm lint
cd contracts && forge fmt --check && forge test
cd packages/circuits && nargo test
```

- A bug fix comes with a test that fails without it.
- Risk math exists in Solidity, Noir and TypeScript. A change to one changes all three, and `packages/shared/test-vectors` proves they agree.
- Amounts, prices and USD values are integers. Never use `number` for them.
- Interface text lives in `packages/shared/src/copy/` and follows [docs/17](docs/17-lexicon.md).
- Don't edit `contracts/src/verifiers/` or `packages/circuits/target/` by hand.

## Pull requests

Keep one change per pull request. Say what changes, why, and what could go wrong. Record a trade-off that the specification does not settle in [`DECISIONS.md`](DECISIONS.md).

Never commit keys, view keys or witness files from a real Lease.
