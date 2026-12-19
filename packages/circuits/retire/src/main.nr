// retire: owner only. Spends the Lease's last note and proves every balance in it is zero, so a
// retired Lease can never hold funds (docs/08 section 9: Retire needs zero debt, checked onchain).
// No new note is made. A Lease with a pending trade has no unspent account note, so it cannot retire
// until the fill is claimed.
use atreid_lib::note::{AccountNote, SLOTS};
use atreid_lib::merkle::DEPTH;
use atreid_lib::auth::{assert_role, ROLE_OWNER};
use atreid_lib::transition::spend;

fn main(
    lease_id: pub Field,
    root: pub Field,
    nullifier: pub Field,
    old: AccountNote,
    lease_secret: Field,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
    owner_secret: Field,
) {
    assert(old.lease_id == lease_id);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(owner_secret, ROLE_OWNER, old.owner_key_hash, old.operator_key_hash, false);
    for i in 0..SLOTS {
        assert(old.balances[i] == 0);
    }
}
