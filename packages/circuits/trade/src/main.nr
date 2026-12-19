// trade: locks amountIn into a batch and checks risk after the trade at the worst allowed price
// (docs/05 section 2, docs/18 sections 5.1, 6.1, 8). Never shows the Lease.
use atreid_lib::note::{AccountNote, PendingTrade, SLOTS};
use atreid_lib::merkle::DEPTH;
use atreid_lib::params::Params;
use atreid_lib::auth::assert_role;
use atreid_lib::transition::{spend, assert_successor, assert_same_balances_except, assert_slots_allowed, values, assert_exposure, action_risk, theta};
use atreid_lib::stats::on_trade;
use atreid_lib::risk::WAD;

fn main(
    root: pub Field,
    nullifier: pub Field,
    pending_commitment: pub Field,
    asset_in: pub u32,
    asset_out: pub u32,
    amount_in: pub u128,
    min_out: pub u128,
    batch_id: pub u64,
    price_epoch: pub u64,
    prices: pub [u128; SLOTS],
    session_open: pub bool,
    epoch_move_bps: pub u128,
    params_hash: pub Field,
    old: AccountNote,
    inner: AccountNote,
    lease_secret: Field,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
    signer_secret: Field,
    role: u8,
    params: Params,
) {
    let _ = price_epoch; // bound by the contract to `prices`
    params.assert_hash(params_hash);
    assert((asset_in < SLOTS) & (asset_out < SLOTS) & (asset_in != asset_out));
    // Only pairs with USDG trade (docs/04 section 9).
    assert((asset_in == 0) | (asset_out == 0));
    assert(params.enabled(asset_out));
    assert((amount_in != 0) & (min_out != 0));

    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(signer_secret, role, old.owner_key_hash, old.operator_key_hash, true);
    assert_successor(old, inner);
    assert(inner.debt_ceiling == old.debt_ceiling);
    assert(old.balances[asset_in] >= amount_in);
    assert(inner.balances[asset_in] == old.balances[asset_in] - amount_in);
    assert(inner.balances[asset_out] == old.balances[asset_out]);
    assert_same_balances_except(old.balances, inner.balances, asset_in, asset_out);
    assert(inner.stats.fields() == on_trade(old.stats).fields());

    // Risk after the trade, at min_out.
    let mut after = inner.balances;
    after[asset_out] += min_out;
    assert_slots_allowed(params, after);
    let v_after = values(params, after, prices);
    assert_exposure(params, v_after);
    let debt = old.debt_ceiling;
    if debt != 0 {
        let th = theta(epoch_move_bps);
        let r_after = action_risk(params, v_after, debt, prices[0], session_open);
        let within = (r_after.borrow_tension_wad <= WAD) & (r_after.tension_wad <= th);
        let r_before = action_risk(params, values(params, old.balances, prices), debt, prices[0], session_open);
        let reduces = (r_after.tension_wad < r_before.tension_wad) & (r_after.tension_wad <= th);
        assert(within | reduces);
    }

    let pending = PendingTrade { inner: inner.commitment(), batch_id, asset_in, asset_out, amount_in, min_out };
    assert(pending.commitment() == pending_commitment);
}
