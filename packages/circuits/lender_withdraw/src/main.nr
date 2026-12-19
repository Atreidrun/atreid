// lender_withdraw: redeems a whole LenderNote to any recipient. The deposit must be in the
// association set (Privacy Pools style, not KYC; docs/18 section 10).
use atreid_lib::note::{LenderNote, lender_nullifier};
use atreid_lib::merkle::{root_from_path, DEPTH};
use atreid_lib::auth::pub_key_hash;

fn main(
    root: pub Field,
    nullifier: pub Field,
    recipient: pub Field,
    shares: pub u128,
    association_root: pub Field,
    owner_secret: Field,
    salt: Field,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
    assoc_siblings: [Field; DEPTH],
    assoc_indices: [bool; DEPTH],
) {
    // The recipient is a public input, so a relayer cannot redirect the payout.
    assert(recipient != 0);
    let note = LenderNote { owner_key_hash: pub_key_hash(owner_secret), shares, salt };
    let c = note.commitment();
    assert(root_from_path(c, siblings, indices) == root);
    assert(root_from_path(c, assoc_siblings, assoc_indices) == association_root);
    // The spending key is the lender secret, so the nullifier is bound to the note owner.
    assert(lender_nullifier(owner_secret, salt) == nullifier);
}
