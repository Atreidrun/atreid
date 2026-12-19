// health: tension in Mode.LIQUIDATION is at most theta_proof. Reveals only the health band.
// Updates ScoreStats (docs/18 sections 6 and 9).
use atreid_lib::note::{AccountNote, debt_ceiling_of, SLOTS};
use atreid_lib::merkle::DEPTH;
use atreid_lib::params::Params;
use atreid_lib::auth::assert_role;
use atreid_lib::transition::{spend, assert_successor, values, liq_risk, theta, equity};
use atreid_lib::stats::{health_band, on_health_proof};

fn main(
    lease_id: pub Field,
    root: pub Field,
    nullifier: pub Field,
    new_commitment: pub Field,
    price_epoch: pub u64,
    prices: pub [u128; SLOTS],
    session_closed: pub bool,
    closed_after_grace: pub bool,
    debt: pub u128,
    band: pub u8,
    day: pub u32,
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
    params.assert_hash(params_hash);
    assert(old.lease_id == lease_id);
    spend(old, lease_secret, siblings, indices, root, nullifier);
    assert_role(signer_secret, role, old.owner_key_hash, old.operator_key_hash, true);
    assert_successor(old, new);
    assert(new.balances == old.balances);
    assert(new.debt_ceiling == debt_ceiling_of(debt));

    let v = values(params, old.balances, prices);
    let r = liq_risk(params, v, debt, prices[0], closed_after_grace);
    assert(r.tension_wad <= theta(epoch_move_bps));
    assert(health_band(r.tension_wad) == band);

    let eq = equity(r, debt, prices[0], params.decimals(0));
    let expected = on_health_proof(old.stats, day, eq, band, session_closed & (debt != 0));
    assert(new.stats.fields() == expected.fields());
    assert(new.commitment() == new_commitment);
}
