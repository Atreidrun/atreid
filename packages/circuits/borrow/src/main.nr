// borrow: debt goes up, USDG arrives in the note. Mode.ACTION checks (docs/05 section 2).
use atreid_lib::note::{AccountNote, debt_ceiling_of, SLOTS};
use atreid_lib::merkle::DEPTH;
use atreid_lib::params::Params;
use atreid_lib::auth::assert_role;
use atreid_lib::transition::{spend, assert_successor, assert_same_balances_except, assert_slots_allowed, values, assert_exposure, action_risk, theta};
use atreid_lib::risk::WAD;

fn main(
    lease_id: pub Field,
    amount: pub u128,
    debt_before: pub u128,
    root: pub Field,
    nullifier: pub Field,
    new_commitment: pub Field,
    price_epoch: pub u64,
    prices: pub [u128; SLOTS],
    session_open: pub bool,
    epoch_move_bps: pub u128,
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
    let _ = price_epoch;
    assert(amount != 0);
    params.assert_hash(params_hash);
    assert(old.lease_id == lease_id);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(signer_secret, role, old.owner_key_hash, old.operator_key_hash, true);
    assert_successor(old, new);
    assert(new.stats.fields() == old.stats.fields());
    assert(new.balances[0] == old.balances[0] + amount);
    assert_same_balances_except(old.balances, new.balances, 0, 0);

    let debt_after = debt_before + amount;
    assert(new.debt_ceiling == debt_ceiling_of(debt_after));

    assert_slots_allowed(params, new.balances);
    let v = values(params, new.balances, prices);
    assert_exposure(params, v);
    let r = action_risk(params, v, debt_after, prices[0], session_open);
    assert(r.borrow_tension_wad <= WAD);
    assert(r.equity_bps >= params.min_equity_bps());
    assert(r.tension_wad <= theta(epoch_move_bps));
    assert(new.commitment() == new_commitment);
}
