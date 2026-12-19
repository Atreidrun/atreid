// treaty: the agent behind a sealed commitment is in this hour's roster and meets the sealed terms (docs/21 section 3).
// Reveals neither the terms nor the agent. The roster is the one of the handshake circuit, so the leaf must hash the
// same way as HandshakeRoster.leafOf.
use atreid_lib::auth::pub_key_hash;
use atreid_lib::hash::{h3, hash};
use atreid_lib::merkle::{DEPTH, root_from_path};

/// "handshake.leaf", "treaty.party" and "treaty.terms" as field elements.
pub global HS_LEAF: Field = 0x68616e647368616b652e6c656166;
pub global TAG_PARTY: Field = 0x7472656174792e7061727479;
pub global TAG_TERMS: Field = 0x7472656174792e7465726d73;
pub global HOUR: u64 = 3600;

pub fn party_tag(key_hash: Field, salt: Field) -> Field {
    h3(TAG_PARTY, key_hash, salt)
}

pub fn terms_commitment(tag: Field, min_tier: u8, max_age: u64, require_clean: bool) -> Field {
    hash([TAG_TERMS, tag, min_tier as Field, max_age as Field, require_clean as Field])
}

fn main(
    root: pub Field,
    epoch: pub u64,
    commitment: pub Field,
    secret: Field,
    salt: Field,
    min_tier: u8,
    max_age: u64,
    require_clean: bool,
    tier: u8,
    last_proof: u64,
    clean: bool,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
) {
    // pub_key_hash also refuses a zero secret.
    let key_hash = pub_key_hash(secret);
    assert(terms_commitment(party_tag(key_hash, salt), min_tier, max_age, require_clean) == commitment);
    let leaf = hash([HS_LEAF, key_hash, tier as Field, last_proof as Field, clean as Field, epoch as Field]);
    assert(root_from_path(leaf, siblings, indices) == root);
    assert(tier >= min_tier);
    // u64 sums and products are range checked, so neither side can wrap.
    assert(last_proof + max_age >= epoch * HOUR);
    if require_clean {
        assert(clean);
    }
}

mod tests {
    use super::{HOUR, HS_LEAF, main, party_tag, terms_commitment};
    use atreid_lib::auth::pub_key_hash;
    use atreid_lib::hash::{h2, hash};
    use atreid_lib::merkle::{DEPTH, zeros};

    global SECRET: Field = 0x1234567;
    global OTHER: Field = 0x7654321;
    global SALT: Field = 77;
    global EPOCH: u64 = 499256;
    global LAST: u64 = 1797320000; // 1,600 s before the hour starts
    global AGE: u64 = 7200;

    fn leaf(secret: Field, tier: u8, clean: bool) -> Field {
        hash([HS_LEAF, pub_key_hash(secret), tier as Field, LAST as Field, clean as Field, EPOCH as Field])
    }

    /// Ours at index 1, another agent's at index 0.
    fn roster(tier: u8, clean: bool) -> (Field, [Field; DEPTH], [bool; DEPTH]) {
        let z = zeros();
        let mut siblings: [Field; DEPTH] = z;
        let mut indices: [bool; DEPTH] = [false; DEPTH];
        siblings[0] = leaf(OTHER, 3, true);
        indices[0] = true;
        let mut cur = h2(siblings[0], leaf(SECRET, tier, clean));
        for i in 1..DEPTH {
            cur = h2(cur, z[i]);
        }
        (cur, siblings, indices)
    }

    fn c(min_tier: u8, max_age: u64, require_clean: bool) -> Field {
        terms_commitment(party_tag(pub_key_hash(SECRET), SALT), min_tier, max_age, require_clean)
    }

    fn run(commitment: Field, secret: Field, salt: Field, min_tier: u8, max_age: u64, rc: bool, tier: u8, clean: bool, epoch: u64) {
        let (root, s, ix) = roster(tier, clean);
        main(root, epoch, commitment, secret, salt, min_tier, max_age, rc, tier, LAST, clean, s, ix);
    }

    #[test]
    fn cross_vector() {
        assert(EPOCH * HOUR == LAST + 1600);
        assert(party_tag(1111, 77) == 703831775364480100306261543896354169033095147436374760962179973677713211442);
        assert(terms_commitment(party_tag(1111, 77), 1, 7200, true) == 2408340460097658735566354711564822823387000355071576958521760995583979784732);
    }

    #[test]
    fn keeps_the_treaty() {
        run(c(1, AGE, true), SECRET, SALT, 1, AGE, true, 2, true, EPOCH);
    }

    #[test]
    fn a_lapse_is_fine_when_the_terms_allow_it() {
        run(c(1, AGE, false), SECRET, SALT, 1, AGE, false, 2, false, EPOCH);
    }

    #[test(should_fail)]
    fn refuses_a_low_tier() {
        run(c(2, AGE, true), SECRET, SALT, 2, AGE, true, 1, true, EPOCH);
    }

    #[test(should_fail)]
    fn refuses_an_old_health_proof() {
        run(c(1, 1599, true), SECRET, SALT, 1, 1599, true, 2, true, EPOCH);
    }

    #[test(should_fail)]
    fn refuses_a_lapse() {
        run(c(1, AGE, true), SECRET, SALT, 1, AGE, true, 2, false, EPOCH);
    }

    #[test(should_fail)]
    fn refuses_softer_terms_than_committed() {
        run(c(2, AGE, true), SECRET, SALT, 1, AGE, true, 1, true, EPOCH);
    }

    #[test(should_fail)]
    fn refuses_another_agent() {
        run(c(1, AGE, true), OTHER, SALT, 1, AGE, true, 2, true, EPOCH);
    }

    #[test(should_fail)]
    fn refuses_another_salt() {
        run(c(1, AGE, true), SECRET, SALT + 1, 1, AGE, true, 2, true, EPOCH);
    }

    #[test(should_fail)]
    fn refuses_another_hour() {
        run(c(1, AGE, true), SECRET, SALT, 1, AGE, true, 2, true, EPOCH + 1);
    }

    #[test(should_fail)]
    fn refuses_a_lied_tier() {
        let (root, s, ix) = roster(1, true);
        main(root, EPOCH, c(2, AGE, true), SECRET, SALT, 2, AGE, true, 3, LAST, true, s, ix);
    }
}
