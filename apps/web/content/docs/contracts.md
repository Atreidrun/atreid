# Contracts

Every rule that protects money lives in code anyone can read, and none of it can be upgraded.

Core: ShieldedPool, NoteTree, LeaseRegistry, BatchSettler, PriceEpochs, LanternRegistry, AnchorVault, InsuranceFund, CreditRegistry, RiskEngine, OracleRouter, MarketCalendar, AtreidConfig, UniswapV3Adapter and Poseidon2Hasher, plus one verifier contract for each of the 13 proof circuits. No function lets the admin, the guardian, an operator or anyone else move lender funds or Lease balances to an arbitrary address, and admin changes wait 48 hours in a timelock. Addresses and explorer links are on the [Tension page](/tension#contracts).

Add-ons: TrancheVault, RiggerPool, BondMarket, KnotDesk, YieldRouter with its ReserveStrategy, TideHedge, LanternStake and AgentEquity are separate contracts next to the core. They change no core contract, take no role and have no admin function. See [Add-ons](/docs/addons).
