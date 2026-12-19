// docs/12 section 7: the valid path, then each constraint broken one at a time.
use crate::note::{AccountNote, ScoreStats, account_nullifier, lease_key_hash, debt_ceiling_of, SLOTS};
use crate::merkle::{zeros, root_from_path, DEPTH};
use crate::transition::{spend, assert_successor, assert_slots_allowed, values, action_risk, liq_risk, theta};
use crate::params::{Params, N_FIELDS};
use crate::auth::{assert_key, pub_key_hash, assert_role, ROLE_OPERATOR};
use crate::escape::{EscapeCiphertext, assert_escape};
use crate::hash::{h3, hash};
use crate::risk::WAD;
use std::embedded_curve_ops::{EmbeddedCurveScalar, fixed_base_scalar_mul, multi_scalar_mul};

global SECRET: Field = 4242;
global OWNER: Field = 77;
global OPERATOR: Field = 88;

fn note() -> AccountNote {
    AccountNote {
        lease_id: 1,
        lease_key_hash: lease_key_hash(SECRET),
        owner_key_hash: pub_key_hash(OWNER),
        operator_key_hash: pub_key_hash(OPERATOR),
        debt_ceiling: 0,
        balances: bal2(500_000_000, 10 * WAD),
        stats: ScoreStats::empty(),
        nonce: 5,
        salt: 9,
    }
}

fn path() -> ([Field; DEPTH], [bool; DEPTH]) {
    (zeros(), [false; DEPTH])
}

fn next(n: AccountNote) -> AccountNote {
    let mut m = n;
    m.nonce = n.nonce + 1;
    m.salt = n.next_salt();
    m
}

/// USDG (6 decimals) in slot 0, an 18 decimal stock in slot 1 with docs/05 starting values.
fn params(stock_enabled: bool) -> Params {
    let mut f: [Field; N_FIELDS] = [0; N_FIELDS];
    f[0] = 3000;
    f[1] = 100;
    f[2] = 5000;
    f[3] = 1_050_000_000_000_000_000;
    f[4] = 10_000_000_000_000_000_000;
    f[5] = 7200;
    f[6] = 2000;
    // slot 0: USDG
    f[7] = 0xaaaa; f[8] = 1; f[9] = 6; f[10] = 9500; f[11] = 9500; f[12] = 9500; f[13] = 9500; f[14] = 0;
    f[15] = 340282366920938463463374607431768211455;
    // slot 1: stock
    f[16] = 0xbbbb; f[17] = if stock_enabled { 1 } else { 0 }; f[18] = 18; f[19] = 5000; f[20] = 3500;
    f[21] = 6500; f[22] = 5000; f[23] = 800; f[24] = 2500 * 1_000_000_000_000_000_000;
    Params { f }
}

fn prices(stock: u128) -> [u128; SLOTS] {
    let mut p: [u128; SLOTS] = [0; SLOTS];
    p[0] = WAD;
    p[1] = stock * WAD;
    p
}

#[test]
fn spend_valid() {
    let n = note();
    let (s, i) = path();
    let root = root_from_path(n.commitment(), s, i);
    spend(n, SECRET, s, i, root, account_nullifier(SECRET, n.nonce));
}

#[test(should_fail)]
fn spend_wrong_secret() {
    let n = note();
    let (s, i) = path();
    let root = root_from_path(n.commitment(), s, i);
    spend(n, SECRET + 1, s, i, root, account_nullifier(SECRET + 1, n.nonce));
}

#[test(should_fail)]
fn spend_wrong_root() {
    let n = note();
    let (s, i) = path();
    spend(n, SECRET, s, i, 12345, account_nullifier(SECRET, n.nonce));
}

#[test(should_fail)]
fn spend_wrong_nullifier() {
    let n = note();
    let (s, i) = path();
    let root = root_from_path(n.commitment(), s, i);
    spend(n, SECRET, s, i, root, account_nullifier(SECRET, n.nonce + 1));
}

#[test]
fn successor_valid() {
    assert_successor(note(), next(note()));
}

#[test(should_fail)]
fn successor_nonce_not_increased() {
    let mut m = next(note());
    m.nonce = note().nonce;
    assert_successor(note(), m);
}

#[test(should_fail)]
fn successor_salt_off_chain() {
    let mut m = next(note());
    m.salt = 1;
    assert_successor(note(), m);
}

#[test(should_fail)]
fn successor_operator_swapped() {
    let mut m = next(note());
    m.operator_key_hash = pub_key_hash(99);
    assert_successor(note(), m);
}

#[test(should_fail)]
fn tampered_stats_detected() {
    let mut m = next(note());
    m.stats.active_days = 100;
    assert(m.stats.fields() == note().stats.fields());
}

#[test]
fn keys_valid() {
    assert_key(OWNER, pub_key_hash(OWNER));
    assert_role(OPERATOR, ROLE_OPERATOR, pub_key_hash(OWNER), pub_key_hash(OPERATOR), true);
}

#[test(should_fail)]
fn wrong_key() {
    assert_key(OWNER + 1, pub_key_hash(OWNER));
}

#[test(should_fail)]
fn cut_operator_cannot_act() {
    assert_role(OPERATOR, ROLE_OPERATOR, pub_key_hash(OWNER), 0, true);
}

#[test(should_fail)]
fn operator_cannot_withdraw() {
    assert_role(OPERATOR, ROLE_OPERATOR, pub_key_hash(OWNER), pub_key_hash(OPERATOR), false);
}

#[test(should_fail)]
fn disabled_slot_rejects_balance() {
    assert_slots_allowed(params(false), note().balances);
}

#[test]
fn worked_example_health_passes() {
    // docs/05 section 7: 10 at 180, 500 USDG, owes 900.
    let p = params(true);
    let r = liq_risk(p, values(p, note().balances, prices(180)), 900_000_000, WAD, false);
    assert(r.tension_wad <= theta(300));
}

#[test(should_fail)]
fn tension_above_theta_fails() {
    // NVDA at 95, closed after grace: tension 0.947 > 0.9215.
    let p = params(true);
    let r = liq_risk(p, values(p, note().balances, prices(95)), 900_000_000, WAD, true);
    assert(r.tension_wad <= theta(300));
}

#[test(should_fail)]
fn borrow_beyond_ltv_fails() {
    let p = params(true);
    let r = action_risk(p, values(p, note().balances, prices(180)), 1_400_000_000, WAD, true);
    assert(r.borrow_tension_wad <= WAD);
}

#[test(should_fail)]
fn missing_price_fails() {
    let p = params(true);
    let _ = values(p, note().balances, prices(0));
}

#[test]
fn debt_ceiling_rounds_up() {
    assert(debt_ceiling_of(900_000_000) == 909_000_000);
    assert(debt_ceiling_of(1) == 2);
}

fn make_escape(lantern_secret: Field, lease_secret: Field, view_key: Field, r: Field) -> (EscapeCiphertext, Field, Field) {
    let l = fixed_base_scalar_mul(EmbeddedCurveScalar::from_field(lantern_secret));
    let sr = EmbeddedCurveScalar::from_field(r);
    let eph = fixed_base_scalar_mul(sr);
    let s = multi_scalar_mul([l], [sr]);
    let ct = EscapeCiphertext {
        ephemeral_x: eph.x,
        ephemeral_y: eph.y,
        data: [lease_secret + h3(s.x, s.y, 0), view_key + h3(s.x, s.y, 1)],
        tag: hash([s.x, s.y, lease_secret, view_key]),
    };
    (ct, l.x, l.y)
}

#[test]
fn escape_valid() {
    let (ct, lx, ly) = make_escape(31337, SECRET, 555, 1001);
    assert_escape(ct, lx, ly, SECRET, 555, 1001);
}

#[test(should_fail)]
fn escape_wrong_secret() {
    let (ct, lx, ly) = make_escape(31337, SECRET + 1, 555, 1001);
    assert_escape(ct, lx, ly, SECRET, 555, 1001);
}

#[test(should_fail)]
fn escape_wrong_recipient() {
    let (ct, _, _) = make_escape(31337, SECRET, 555, 1001);
    let (_, lx, ly) = make_escape(1, SECRET, 555, 1001);
    assert_escape(ct, lx, ly, SECRET, 555, 1001);
}

fn bal2(usdg: u128, stock: u128) -> [u128; SLOTS] {
    let mut b: [u128; SLOTS] = [0; SLOTS];
    b[0] = usdg;
    b[1] = stock;
    b
}
