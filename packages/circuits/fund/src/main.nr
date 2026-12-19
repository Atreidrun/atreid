// fund: adds USDG to a note without showing the Lease (docs/18 section 5.1, V2).
use atreid_lib::note::AccountNote;
use atreid_lib::merkle::DEPTH;
use atreid_lib::params::Params;
use atreid_lib::auth::assert_role;
use atreid_lib::transition::{spend, assert_successor, assert_same_balances_except};
use atreid_lib::stats::on_flow;
use atreid_lib::risk::{asset_value, WAD};

fn main(
    amount: pub u128,
    root: pub Field,
    nullifier: pub Field,
    new_commitment: pub Field,
    params_hash: pub Field,
    old: AccountNote,
    new: AccountNote,
    lease_secret: Field,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
    signer_secret: Field,
    role: u8,
    params: Params,
) {
    assert(amount != 0);
    params.assert_hash(params_hash);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(signer_secret, role, old.owner_key_hash, old.operator_key_hash, true);
    assert_successor(old, new);
    assert(new.debt_ceiling == old.debt_ceiling);
    assert(new.balances[0] == old.balances[0] + amount);
    assert_same_balances_except(old.balances, new.balances, 0, 0);
    // USDG is valued at 1.0 for net deposits (docs/05 section 1).
    let expected = on_flow(old.stats, asset_value(amount, WAD, params.decimals(0)), true);
    assert(new.stats.fields() == expected.fields());
    assert(new.commitment() == new_commitment);
}
