// repay: USDG leaves the note to the vault and debt goes down. Allowed on a frozen Lease.
use atreid_lib::note::{AccountNote, debt_ceiling_of};
use atreid_lib::merkle::DEPTH;
use atreid_lib::auth::assert_role;
use atreid_lib::transition::{spend, assert_successor, assert_same_balances_except};

fn main(
    lease_id: pub Field,
    amount: pub u128,
    debt_after: pub u128,
    root: pub Field,
    nullifier: pub Field,
    new_commitment: pub Field,
    old: AccountNote,
    new: AccountNote,
    lease_secret: Field,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
    signer_secret: Field,
    role: u8,
) {
    assert(amount != 0);
    assert(old.lease_id == lease_id);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(signer_secret, role, old.owner_key_hash, old.operator_key_hash, true);
    assert_successor(old, new);
    assert(new.stats.fields() == old.stats.fields());
    assert(old.balances[0] >= amount);
    assert(new.balances[0] == old.balances[0] - amount);
    assert_same_balances_except(old.balances, new.balances, 0, 0);
    assert(new.debt_ceiling == debt_ceiling_of(debt_after));
    assert(new.commitment() == new_commitment);
}
