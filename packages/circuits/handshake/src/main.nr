// handshake: an agent proves its Lease is fresh and in good standing without showing which Lease it is
// (docs/19 section 4). The roster is a per hour Poseidon2 tree of enrolled agents built onchain by
// HandshakeRoster; this circuit shows knowledge of the handshake secret behind one leaf and that the leaf meets
// the verifier's terms. Reveals only the terms, the roster root and a nullifier bound to the verifier's scope.
use atreid_lib::auth::pub_key_hash;
use atreid_lib::hash::{h3, hash};
use atreid_lib::merkle::{DEPTH, root_from_path};

/// "handshake.leaf" and "handshake.null" as field elements, the same constants as HandshakeRoster.
pub global HS_LEAF: Field = 0x68616e647368616b652e6c656166;
pub global HS_NULL: Field = 0x68616e647368616b652e6e756c6c;

pub fn roster_leaf(key_hash: Field, tier: u8, last_proof: u64, clean: bool, epoch: u64) -> Field {
    hash([HS_LEAF, key_hash, tier as Field, last_proof as Field, clean as Field, epoch as Field])
}

pub fn presentation_nullifier(secret: Field, scope: Field) -> Field {
    h3(HS_NULL, secret, scope)
}

fn main(
    root: pub Field,
    epoch: pub u64,
    min_tier: pub u8,
    fresh_after: pub u64,
    require_clean: pub bool,
    scope: pub Field,
    nullifier: pub Field,
    secret: Field,
    tier: u8,
    last_proof: u64,
    clean: bool,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
) {
    // pub_key_hash also refuses a zero secret.
    let key_hash = pub_key_hash(secret);
    let leaf = roster_leaf(key_hash, tier, last_proof, clean, epoch);
    assert(root_from_path(leaf, siblings, indices) == root);
    assert(tier >= min_tier);
    assert(last_proof >= fresh_after);
    if require_clean {
        assert(clean);
    }
    assert(nullifier == presentation_nullifier(secret, scope));
}

mod tests {
    use super::{main, presentation_nullifier, roster_leaf};
    use atreid_lib::auth::pub_key_hash;
    use atreid_lib::hash::h2;
    use atreid_lib::merkle::{DEPTH, root_from_path, zeros};

    global SECRET: Field = 0x1234567;
    global OTHER: Field = 0x7654321;
    global EPOCH: u64 = 499256;
    global LAST: u64 = 1797326100;
    global SCOPE: Field = 0xabcdef;

    /// A two leaf roster: ours at index 1, another agent's at index 0. Returns the root and our path.
    fn roster(tier: u8, clean: bool) -> (Field, [Field; DEPTH], [bool; DEPTH]) {
        let ours = roster_leaf(pub_key_hash(SECRET), tier, LAST, clean, EPOCH);
        let theirs = roster_leaf(pub_key_hash(OTHER), 3, LAST, true, EPOCH);
        let z = zeros();
        let mut siblings: [Field; DEPTH] = z;
        let mut indices: [bool; DEPTH] = [false; DEPTH];
        siblings[0] = theirs;
        indices[0] = true;
        let mut cur = h2(theirs, ours);
        for i in 1..DEPTH {
            cur = h2(cur, z[i]);
        }
        assert(root_from_path(ours, siblings, indices) == cur);
        (cur, siblings, indices)
    }

    #[test]
    fn presents_a_fresh_clean_agent() {
        let (root, s, ix) = roster(2, true);
        main(root, EPOCH, 1, LAST - 3600, true, SCOPE, presentation_nullifier(SECRET, SCOPE), SECRET, 2, LAST, true, s, ix);
    }

    #[test]
    fn same_agent_other_scope_has_another_nullifier() {
        assert(presentation_nullifier(SECRET, SCOPE) != presentation_nullifier(SECRET, SCOPE + 1));
        assert(presentation_nullifier(SECRET, SCOPE) != presentation_nullifier(OTHER, SCOPE));
    }

    #[test(should_fail)]
    fn refuses_a_low_tier() {
        let (root, s, ix) = roster(1, true);
        main(root, EPOCH, 2, LAST - 3600, true, SCOPE, presentation_nullifier(SECRET, SCOPE), SECRET, 1, LAST, true, s, ix);
    }

    #[test(should_fail)]
    fn refuses_a_stale_proof() {
        let (root, s, ix) = roster(2, true);
        main(root, EPOCH, 1, LAST + 1, true, SCOPE, presentation_nullifier(SECRET, SCOPE), SECRET, 2, LAST, true, s, ix);
    }

    #[test(should_fail)]
    fn refuses_a_lapse_when_clean_is_required() {
        let (root, s, ix) = roster(2, false);
        main(root, EPOCH, 1, LAST - 3600, true, SCOPE, presentation_nullifier(SECRET, SCOPE), SECRET, 2, LAST, false, s, ix);
    }

    #[test]
    fn accepts_a_lapse_when_clean_is_not_required() {
        let (root, s, ix) = roster(2, false);
        main(root, EPOCH, 1, LAST - 3600, false, SCOPE, presentation_nullifier(SECRET, SCOPE), SECRET, 2, LAST, false, s, ix);
    }

    #[test(should_fail)]
    fn refuses_a_wrong_secret() {
        let (root, s, ix) = roster(2, true);
        main(root, EPOCH, 1, LAST - 3600, true, SCOPE, presentation_nullifier(OTHER, SCOPE), OTHER, 2, LAST, true, s, ix);
    }

    #[test(should_fail)]
    fn refuses_a_lied_tier() {
        // The leaf says tier 1; claiming tier 3 changes the leaf, so the path no longer reaches the root.
        let (root, s, ix) = roster(1, true);
        main(root, EPOCH, 2, LAST - 3600, true, SCOPE, presentation_nullifier(SECRET, SCOPE), SECRET, 3, LAST, true, s, ix);
    }

    #[test(should_fail)]
    fn refuses_another_epoch() {
        let (root, s, ix) = roster(2, true);
        main(root, EPOCH + 1, 1, LAST - 3600, true, SCOPE, presentation_nullifier(SECRET, SCOPE), SECRET, 2, LAST, true, s, ix);
    }

    #[test(should_fail)]
    fn refuses_a_forged_nullifier() {
        let (root, s, ix) = roster(2, true);
        main(root, EPOCH, 1, LAST - 3600, true, SCOPE, presentation_nullifier(SECRET, SCOPE + 1), SECRET, 2, LAST, true, s, ix);
    }
}
