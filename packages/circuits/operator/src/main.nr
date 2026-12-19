// operator: owner only. Sets a new operator key hash, or clears it (cut).
use atreid_lib::note::AccountNote;
use atreid_lib::merkle::DEPTH;
use atreid_lib::auth::{assert_role, ROLE_OWNER};
use atreid_lib::transition::{spend, assert_successor_keys};

fn main(
    lease_id: pub Field,
    is_cut: pub bool,
    root: pub Field,
    nullifier: pub Field,
    new_commitment: pub Field,
    old: AccountNote,
    new: AccountNote,
    lease_secret: Field,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
    owner_secret: Field,
) {
    assert(old.lease_id == lease_id);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(owner_secret, ROLE_OWNER, old.owner_key_hash, old.operator_key_hash, false);
    assert_successor_keys(old, new);
    assert(new.balances == old.balances);
    assert(new.debt_ceiling == old.debt_ceiling);
    assert(new.stats.fields() == old.stats.fields());
    if is_cut {
        assert(new.operator_key_hash == 0);
    } else {
        assert(new.operator_key_hash != 0);
    }
    assert(new.commitment() == new_commitment);
}
