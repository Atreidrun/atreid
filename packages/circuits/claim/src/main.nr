// claim: the note receives the batch result, or its original asset back if the batch failed (docs/18 section 8).
use atreid_lib::note::{AccountNote, PendingTrade, pending_nullifier, lease_key_hash};
use atreid_lib::merkle::{root_from_path, DEPTH};
use atreid_lib::auth::assert_role;
use atreid_lib::transition::{assert_successor, assert_same_balances_except};
use atreid_lib::risk::{mul_div_down, WAD};

fn main(
    root: pub Field,
    pending_nullifier_pub: pub Field,
    new_commitment: pub Field,
    batch_id: pub u64,
    asset_in: pub u32,
    asset_out: pub u32,
    clearing_wad: pub u128, // raw output units per raw input unit, WAD
    refund: pub bool,
    inner: AccountNote,
    amount_in: u128,
    min_out: u128,
    new: AccountNote,
    lease_secret: Field,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
    signer_secret: Field,
    role: u8,
) {
    let pending = PendingTrade { inner: inner.commitment(), batch_id, asset_in, asset_out, amount_in, min_out };
    assert(lease_key_hash(lease_secret) == inner.lease_key_hash);
    assert(root_from_path(pending.commitment(), siblings, indices) == root);
    assert(pending_nullifier(lease_secret, inner.nonce) == pending_nullifier_pub);
    assert_role(signer_secret, role, inner.owner_key_hash, inner.operator_key_hash, true);

    assert_successor(inner, new);
    assert(new.debt_ceiling == inner.debt_ceiling);
    assert(new.stats.fields() == inner.stats.fields());
    if refund {
        assert(new.balances[asset_in] == inner.balances[asset_in] + amount_in);
        assert_same_balances_except(inner.balances, new.balances, asset_in, asset_in);
    } else {
        let out = mul_div_down(amount_in, clearing_wad, WAD);
        assert(out >= min_out);
        assert(new.balances[asset_out] == inner.balances[asset_out] + out);
        assert_same_balances_except(inner.balances, new.balances, asset_out, asset_out);
    }
    assert(new.commitment() == new_commitment);
}
