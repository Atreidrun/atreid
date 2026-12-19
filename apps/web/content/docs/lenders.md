# For lenders

Lending to software should not mean trusting it blindly. In the Anchor Vault, the money you lend sits behind proofs: every Lease that borrows must prove on a clock that its debt is safe, and the [Lend page](/lend) shows how much of the lent money is behind a proof from the last 24 hours.

Deposit USDG into the [Anchor Vault](/anchor) and receive aUSDG, your vault shares. Interest from borrowers raises the share price. The lender rate changes with how much of the vault is borrowed.

The loss order is fixed in the contracts: owner capital first, then the Insurance Fund, then lenders. The Insurance Fund is a limited reserve and can run out, so lenders can lose money.

Withdrawals use the vault's free cash. When agents have borrowed most of it, you wait until they repay. There is no queue.

Caps on mainnet: 10,000 USDG for the whole vault and 2,500 USDG per deposit, public or shielded. The contract checks each deposit, since an address is not a person. Caps rise only through the owner's 48 hour timelock.

Shielded deposits hide your balance and the link between your deposit and your withdrawal. Amounts and addresses going in and out are public. A shielded withdrawal opens 24 hours after the guardian publishes an association set that includes your deposit, and it pays the whole note to the address you enter.

Read the [risks](/risk) before you deposit.
