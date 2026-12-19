// Shared steps for every circuit that spends an AccountNote and writes the next one.
use crate::note::{AccountNote, account_nullifier, lease_key_hash, SLOTS};
use crate::merkle::{root_from_path, DEPTH};
use crate::params::Params;
use crate::risk::{asset_value, debt_usd, risk, Risk, WAD, BPS};

/// The old note is in the tree under `root`, `nullifier` is its nullifier, and the prover holds leaseSecret.
pub fn spend(old: AccountNote, lease_secret: Field, siblings: [Field; DEPTH], indices: [bool; DEPTH], root: Field, nullifier: Field) {
    assert(lease_key_hash(lease_secret) == old.lease_key_hash);
    assert(root_from_path(old.commitment(), siblings, indices) == root);
    assert(account_nullifier(lease_secret, old.nonce) == nullifier);
}

/// Identity fields carry over, the nonce goes up by one and the salt follows the chain.
/// The operator key may change only through the `operator` circuit (it uses assert_successor_keys).
pub fn assert_successor(old: AccountNote, new: AccountNote) {
    assert_successor_keys(old, new);
    assert(new.operator_key_hash == old.operator_key_hash);
}

pub fn assert_successor_keys(old: AccountNote, new: AccountNote) {
    assert(new.lease_id == old.lease_id);
    assert(new.lease_key_hash == old.lease_key_hash);
    assert(new.owner_key_hash == old.owner_key_hash);
    assert(new.nonce == old.nonce + 1);
    assert(new.salt == old.next_salt());
}

/// Everything except the listed changes is equal. Callers then assert their own changes.
pub fn assert_same_stats(a: AccountNote, b: AccountNote) {
    assert(a.stats.fields() == b.stats.fields());
}

pub fn assert_same_balances_except(a: [u128; SLOTS], b: [u128; SLOTS], i: u32, j: u32) {
    for s in 0..SLOTS {
        if (s != i) & (s != j) {
            assert(a[s] == b[s]);
        }
    }
}

/// Disabled or unlisted slots must hold nothing new (docs/18 section 4).
pub fn assert_slots_allowed(p: Params, balances: [u128; SLOTS]) {
    for s in 1..SLOTS {
        if !p.enabled(s) {
            assert(balances[s] == 0);
        }
    }
}

pub fn values(p: Params, balances: [u128; SLOTS], prices: [u128; SLOTS]) -> [u128; SLOTS] {
    let mut v: [u128; SLOTS] = [0; SLOTS];
    for s in 0..SLOTS {
        if balances[s] != 0 {
            assert(prices[s] != 0);
            v[s] = asset_value(balances[s], prices[s], p.decimals(s));
        }
    }
    v
}

/// Per asset exposure cap (docs/18 section 13), checked in action mode.
pub fn assert_exposure(p: Params, v: [u128; SLOTS]) {
    for s in 1..SLOTS {
        assert(v[s] <= p.max_exposure_usd(s));
    }
}

/// Risk in Mode.ACTION.
pub fn action_risk(p: Params, v: [u128; SLOTS], debt_usdg: u128, usdg_price: u128, session_open: bool) -> Risk {
    let (ltv, lt) = p.action_params(session_open);
    risk(v, ltv, lt, debt_usd(debt_usdg, usdg_price, p.decimals(0)))
}

/// Risk in Mode.LIQUIDATION.
pub fn liq_risk(p: Params, v: [u128; SLOTS], debt_usdg: u128, usdg_price: u128, closed_after_grace: bool) -> Risk {
    let lt = p.liquidation_lt(closed_after_grace);
    risk(v, [0; SLOTS], lt, debt_usd(debt_usdg, usdg_price, p.decimals(0)))
}

/// Equity in USD (WAD), floored at zero.
pub fn equity(r: Risk, debt_usdg: u128, usdg_price: u128, usdg_decimals: u8) -> u128 {
    let d = debt_usd(debt_usdg, usdg_price, usdg_decimals);
    if r.collateral_usd > d { r.collateral_usd - d } else { 0 }
}

pub fn theta(epoch_move_bps: u128) -> u128 {
    crate::risk::theta_proof_wad(epoch_move_bps)
}

pub global ONE: u128 = WAD;
pub global BPS_U: u128 = BPS;
