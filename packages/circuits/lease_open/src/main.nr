// lease_open: creates the first (empty) AccountNote and proves the escape ciphertext (docs/18 sections 5.1, 7.1).
use atreid_lib::note::{AccountNote, ScoreStats, lease_key_hash, SLOTS};
use atreid_lib::auth::assert_key;
use atreid_lib::hash::hash;
use atreid_lib::escape::{EscapeCiphertext, assert_escape};

fn main(
    lease_id: pub Field,
    lease_key_hash_pub: pub Field,
    owner_key_hash: pub Field,
    operator_key_hash: pub Field,
    view_key_hash: pub Field,
    lantern_x: pub Field,
    lantern_y: pub Field,
    escape: pub EscapeCiphertext,
    commitment: pub Field,
    owner_secret: Field,
    lease_secret: Field,
    view_key: Field,
    escape_r: Field,
    salt: Field,
) {
    assert(lease_secret != 0);
    assert_key(owner_secret, owner_key_hash);
    assert(lease_key_hash(lease_secret) == lease_key_hash_pub);
    // Poseidon2(viewKey), so LanternRegistry.revealEscape can check a reveal without curve math.
    assert(view_key != 0);
    assert(hash([view_key]) == view_key_hash);
    assert_escape(escape, lantern_x, lantern_y, lease_secret, view_key, escape_r);
    let note = AccountNote {
        lease_id,
        lease_key_hash: lease_key_hash_pub,
        owner_key_hash,
        operator_key_hash,
        debt_ceiling: 0,
        balances: [0; SLOTS],
        stats: ScoreStats::empty(),
        nonce: 0,
        salt,
    };
    assert(note.commitment() == commitment);
}
