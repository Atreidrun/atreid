// withdraw: owner only. Tokens go to the address registered at lease_open (checked onchain).
// With debt, the note must stay within the Mode.ACTION limits afterwards.
use atreid_lib::note::{AccountNote, debt_ceiling_of, SLOTS};
use atreid_lib::merkle::DEPTH;
use atreid_lib::params::Params;
use atreid_lib::auth::{assert_role, ROLE_OWNER};
use atreid_lib::transition::{spend, assert_successor, assert_same_balances_except, values, action_risk, theta};
use atreid_lib::stats::on_flow;
use atreid_lib::risk::{asset_value, WAD};

fn main(
    lease_id: pub Field,
    asset: pub u32,
    amount: pub u128,
    debt: pub u128,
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
    owner_secret: Field,
    params: Params,
) {
    let _ = price_epoch;
    params.assert_hash(params_hash);
    assert((asset < SLOTS) & (amount != 0));
    assert(old.lease_id == lease_id);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(owner_secret, ROLE_OWNER, old.owner_key_hash, old.operator_key_hash, false);
    assert_successor(old, new);
    assert(old.balances[asset] >= amount);
    assert(new.balances[asset] == old.balances[asset] - amount);
    assert_same_balances_except(old.balances, new.balances, asset, asset);
    assert(new.debt_ceiling == debt_ceiling_of(debt));

    let v = values(params, new.balances, prices);
    if debt != 0 {
        let r = action_risk(params, v, debt, prices[0], session_open);
        assert(r.borrow_tension_wad <= WAD);
        assert(r.equity_bps >= params.min_equity_bps());
        assert(r.tension_wad <= theta(epoch_move_bps));
    }
    let value = if prices[asset] == 0 { 0 } else { asset_value(amount, prices[asset], params.decimals(asset)) };
    let expected = on_flow(old.stats, value, false);
    assert(new.stats.fields() == expected.fields());
    assert(new.commitment() == new_commitment);
}
