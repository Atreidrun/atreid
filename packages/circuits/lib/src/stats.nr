// docs/18 section 9 and docs/06. ScoreStats updates and the score formula, integers only.
use crate::note::ScoreStats;
use crate::risk::{mul_div_down, WAD, BPS};

pub global WAD_FIELD: Field = 1_000_000_000_000_000_000;

/// healthBand: 0 under 0.6, 1 under 0.85, 2 up to theta_proof (docs/18 section 6.3).
pub fn health_band(tension_wad: u128) -> u8 {
    if tension_wad < 600_000_000_000_000_000 {
        0
    } else if tension_wad < 850_000_000_000_000_000 {
        1
    } else {
        2
    }
}

pub fn on_health_proof(s: ScoreStats, day: u32, equity_usd: u128, band: u8, closed_with_debt: bool) -> ScoreStats {
    let mut n = s;
    if n.first_day == 0 {
        n.first_day = day;
        n.equity_start_usd = equity_usd;
    }
    if day != n.last_active_day {
        assert(day > n.last_active_day);
        n.active_days += 1;
        n.last_active_day = day;
    }
    n.health_proofs += 1;
    if equity_usd > n.peak_equity_usd {
        n.peak_equity_usd = equity_usd;
    }
    if n.peak_equity_usd != 0 {
        let dd = mul_div_down(n.peak_equity_usd - equity_usd, BPS, n.peak_equity_usd) as u32;
        if dd > n.max_drawdown_bps {
            n.max_drawdown_bps = dd;
        }
    }
    n.equity_now_usd = equity_usd;
    if band == 2 {
        n.session_breaches += 1;
    }
    if closed_with_debt & (band >= 1) {
        n.closed_session_use += 1;
    }
    n
}

/// Adds (positive) or removes (negative) value from net deposits.
pub fn on_flow(s: ScoreStats, value_usd: u128, is_deposit: bool) -> ScoreStats {
    let mut n = s;
    let v = value_usd as Field;
    n.net_deposits_usd = if is_deposit { n.net_deposits_usd + v } else { n.net_deposits_usd - v };
    crate::note::assert_i128(n.net_deposits_usd);
    n
}

pub fn on_trade(s: ScoreStats) -> ScoreStats {
    let mut n = s;
    n.trade_count += 1;
    n
}

fn min_u(a: u128, b: u128) -> u128 {
    if a < b { a } else { b }
}

/// docs/06 section 3. Returns a score from 0 to 1000. `today` is the proof epochDay.
/// R (never reeled in) is 1 here: a Lease with a lapse on record cannot prove a tier (checked onchain).
pub fn score(s: ScoreStats, today: u32) -> u128 {
    let hp: u128 = if s.health_proofs == 0 { 1 } else { s.health_proofs as u128 };
    let a = mul_div_down(min_u(s.active_days as u128, 30), WAD, 30);
    let t = WAD - mul_div_down(min_u(s.session_breaches as u128, hp), WAD, hp);
    let r = WAD;
    let d = WAD - mul_div_down(min_u(s.max_drawdown_bps as u128, 5000), WAD, 5000);
    let l = WAD - mul_div_down(min_u(s.closed_session_use as u128, hp), WAD, hp);

    // Return = (equityNow - equityStart - netDeposits) / (equityStart + max(netDeposits, 0)), as signed WAD.
    let nd = s.net_deposits_usd;
    let nd_pos = nd.lt(170141183460469231731687303715884105728);
    let nd_abs: u128 = if nd_pos { nd as u128 } else { (-nd) as u128 };
    let denom = s.equity_start_usd + (if nd_pos { nd_abs } else { 0 });
    let base = s.equity_start_usd + (if nd_pos { nd_abs } else { 0 });
    let top_plus = s.equity_now_usd + (if nd_pos { 0 } else { nd_abs });
    // C = clamp((return - maxDrawdown) / 0.2, 0, 1). Only a positive excess counts.
    let mut c: u128 = 0;
    if (denom != 0) & (top_plus > base) {
        let ret = mul_div_down(top_plus - base, WAD, denom);
        let dd = mul_div_down(s.max_drawdown_bps as u128, WAD, BPS);
        if ret > dd {
            c = min_u(mul_div_down(ret - dd, 5, 1), WAD);
        }
    }

    let raw = mul_div_down(15 * a + 25 * t + 20 * r + 20 * d + 10 * l + 10 * c, 1000, 100 * WAD);
    let days = if (s.first_day == 0) | (today < s.first_day) { 0 } else { (today - s.first_day) as u128 };
    let age = mul_div_down(min_u(days, 30), WAD, 30);
    let cap = min_u(mul_div_down(s.equity_now_usd, WAD, 1000 * WAD), WAD);
    let m1 = WAD / 2 + age / 2;
    let m2 = WAD / 2 + cap / 2;
    mul_div_down(mul_div_down(raw, m1, WAD), m2, WAD)
}

pub fn tier_threshold(tier: u8) -> (u128, u32) {
    if tier == 1 {
        (550, 7)
    } else if tier == 2 {
        (700, 21)
    } else {
        assert(tier == 3);
        (820, 45)
    }
}

#[test]
fn band_edges() {
    assert(health_band(599_999_999_999_999_999) == 0);
    assert(health_band(600_000_000_000_000_000) == 1);
    assert(health_band(850_000_000_000_000_000) == 2);
}

#[test]
fn perfect_record_scores_1000() {
    let mut s = ScoreStats::empty();
    s.first_day = 100;
    s.active_days = 30;
    s.health_proofs = 100;
    s.equity_start_usd = 1000 * WAD;
    s.equity_now_usd = 1300 * WAD;
    s.peak_equity_usd = 1300 * WAD;
    assert(score(s, 130) == 1000);
}

#[test]
fn young_small_lease_is_discounted() {
    let mut s = ScoreStats::empty();
    s.first_day = 100;
    s.active_days = 30;
    s.health_proofs = 100;
    s.equity_start_usd = 1000 * WAD;
    s.equity_now_usd = 1300 * WAD;
    s.peak_equity_usd = 1300 * WAD;
    assert(score(s, 100) == 500);
}
