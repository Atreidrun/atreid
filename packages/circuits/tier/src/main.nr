// tier: proves score >= threshold(targetTier) and activeDays >= minDays (docs/06 section 4, docs/18 section 9).
// Reveals only targetTier and epochDay. Lapse history and time in tier are checked onchain.
use atreid_lib::note::AccountNote;
use atreid_lib::merkle::DEPTH;
use atreid_lib::auth::assert_role;
use atreid_lib::transition::assert_successor;
use atreid_lib::transition::spend;
use atreid_lib::stats::{score, tier_threshold};

fn main(
    lease_id: pub Field,
    target_tier: pub u8,
    epoch_day: pub u32,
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
    assert(old.lease_id == lease_id);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(signer_secret, role, old.owner_key_hash, old.operator_key_hash, true);
    assert_successor(old, new);
    assert(new.balances == old.balances);
    assert(new.debt_ceiling == old.debt_ceiling);
    assert(new.stats.fields() == old.stats.fields());

    let (min_score, min_days) = tier_threshold(target_tier);
    assert(old.stats.active_days >= min_days);
    assert(score(old.stats, epoch_day) >= min_score);
    assert(new.commitment() == new_commitment);
}
