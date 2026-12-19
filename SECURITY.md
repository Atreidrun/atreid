# Security

## Report a vulnerability

Use **Security > Report a vulnerability** on this repository. The report stays private between you and the maintainers. Please don't open a public issue or publish details before a fix is deployed.

We acknowledge reports within 72 hours and share a fix plan within 14 days.

A useful report names the affected contract, circuit or service, the conditions, the impact, and has a proof of concept. A failing Foundry or Noir test is ideal.

## What matters most

1. Moving, locking or minting funds in `ShieldedPool`, `AnchorVault` or `BatchSettler`.
2. A witness that satisfies a circuit but should not, or a public input that is not bound.
3. Linking a trade to a Lease, or reading a note, beyond what [docs/18](docs/18-zk-privacy.md) says is public.
4. Any path that gives a role more power than [docs/principles.md](docs/principles.md) allows.
5. Getting an operator key to sign past the Helm's checks.

Known limits are listed in [docs/14](docs/14-security-and-compliance.md), [docs/18](docs/18-zk-privacy.md) and [`UNDERCONSTRAINED.md`](packages/circuits/UNDERCONSTRAINED.md).

## Testing

Static analysis results are in [`contracts/SLITHER.md`](contracts/SLITHER.md).

Test on a local chain or with your own testnet accounts. Please don't disrupt the hosted services or touch other people's Leases.
