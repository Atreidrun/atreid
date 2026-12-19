// reel: reel-in of a lapsed Lease whose escape key was revealed (docs/05 section 4, docs/18 section 7).
// The Lease USDG repays first with no bonus. Then the reeler repays up to the close factor
// and seizes one asset with the bonus. Authority is leaseSecret alone (public after the reveal).
use atreid_lib::note::{AccountNote, debt_ceiling_of, SLOTS};
use atreid_lib::merkle::DEPTH;
use atreid_lib::params::Params;
use atreid_lib::transition::{spend, assert_successor, values, liq_risk};
use atreid_lib::risk::{debt_usd, reel};

fn main(
    lease_id: pub Field,
    root: pub Field,
    nullifier: pub Field,
    remaining_commitment: pub Field,
    debt: pub u128,
    usdg_repaid_first: pub u128,
    repay_requested: pub u128,
    repay: pub u128,
    seize_slot: pub u32,
    seize: pub u128,
    emptied: pub bool, // every balance is zero afterwards, so leftover debt can be written off
    price_epoch: pub u64,
    prices: pub [u128; SLOTS],
    closed_after_grace: pub bool,
    params_hash: pub Field,
    old: AccountNote,
    new: AccountNote,
    lease_secret: Field,
    siblings: [Field; DEPTH],
    indices: [bool; DEPTH],
    params: Params,
) {
    let _ = price_epoch;
    params.assert_hash(params_hash);
    assert(old.lease_id == lease_id);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_successor(old, new);
    assert(new.stats.fields() == old.stats.fields());

    // 1. The Lease USDG repays first.
    let u = if old.balances[0] < debt { old.balances[0] } else { debt };
    assert(usdg_repaid_first == u);
    let mut b = old.balances;
    b[0] -= u;
    let debt1 = debt - u;

    if debt1 == 0 {
        assert((repay == 0) & (seize == 0));
    } else {
        assert((seize_slot > 0) & (seize_slot < SLOTS));
        // USDG cannot be picked unless it is the only collateral left; after step 1 the USDG slot is empty.
        assert(prices[seize_slot] != 0); // stale prices are zeroed by the contract
        let v = values(params, b, prices);
        let r = liq_risk(params, v, debt1, prices[0], closed_after_grace);
        let (rp, sz) = reel(
            params.full_close_tension_wad(),
            params.dust_usd(),
            params.close_factor_bps(),
            params.reel_bonus(seize_slot),
            r.tension_wad,
            debt1,
            debt_usd(debt1, prices[0], params.decimals(0)),
            repay_requested,
            prices[0],
            params.decimals(0),
            prices[seize_slot],
            params.decimals(seize_slot),
            b[seize_slot],
        );
        assert((rp == repay) & (sz == seize));
        b[seize_slot] -= sz;
    }
    assert(new.balances == b);
    let mut all_zero = true;
    for s in 0..SLOTS {
        if b[s] != 0 {
            all_zero = false;
        }
    }
    assert(emptied == all_zero);
    assert(new.debt_ceiling == debt_ceiling_of(debt1 - repay));
    assert(new.commitment() == remaining_commitment);
}
