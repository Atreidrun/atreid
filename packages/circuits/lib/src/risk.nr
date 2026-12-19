// docs/05. Must agree bit for bit with AtreidMath.sol and packages/shared/src/math.ts.
// The doc path packages/circuits/lib/risk.nr is served by this module (see DECISIONS.md).
//
// Wide math: a * b is computed in the field (about 254 bits). Every product is bounded to
// 250 bits and checked, so it never wraps. Division is done by an unconstrained helper and
// then constrained: q * d + r == a * b, r < d.

pub global WAD: u128 = 1_000_000_000_000_000_000;
pub global BPS: u128 = 10_000;
pub global MAX: u128 = 0xffffffffffffffffffffffffffffffff;

unconstrained fn div_field(n: Field, d: u128) -> (u128, u128) {
    let bits: [bool; 250] = n.to_le_bits();
    let mut q: u128 = 0;
    let mut r: u128 = 0;
    for i in 0..250 {
        let bit = bits[249 - i] as u128;
        r = r * 2 + bit;
        // q can exceed 128 bits only if the caller passed an out of range quotient,
        // which the constrained check below then rejects.
        let take = r >= d;
        if take { r -= d; }
        if i >= 122 { q = q * 2 + (take as u128); }
    }
    (q, r)
}

pub fn mul_div_down(a: u128, b: u128, d: u128) -> u128 {
    assert(d != 0);
    assert(d < (1 as u128) << 126);
    let prod = (a as Field) * (b as Field);
    prod.assert_max_bit_size::<250>();
    // Safety: q and r are fully constrained by the two asserts below.
    let (q, r) = unsafe { div_field(prod, d) };
    assert(r < d);
    assert((q as Field) * (d as Field) + (r as Field) == prod);
    q
}

pub fn mul_div_up(a: u128, b: u128, d: u128) -> u128 {
    let q = mul_div_down(a, b, d);
    let exact = (q as Field) * (d as Field) == (a as Field) * (b as Field);
    if exact { q } else { q + 1 }
}

pub fn pow10(d: u8) -> u128 {
    let mut x: u128 = 1;
    for i in 0..38 { if i < d as u32 { x *= 10; } }
    x
}

pub fn asset_value(balance: u128, price_wad: u128, decimals: u8) -> u128 {
    mul_div_down(balance, price_wad, pow10(decimals))
}

pub fn debt_usd(debt_usdg: u128, price_usdg_wad: u128, decimals_usdg: u8) -> u128 {
    mul_div_up(debt_usdg, price_usdg_wad, pow10(decimals_usdg))
}

pub struct Risk {
    pub collateral_usd: u128,
    pub borrow_capacity_usd: u128,
    pub liq_capacity_usd: u128,
    pub tension_wad: u128,
    pub borrow_tension_wad: u128,
    pub equity_bps: u128,
}

pub fn risk<let N: u32>(values: [u128; N], ltv_bps: [u128; N], lt_bps: [u128; N], debt: u128) -> Risk {
    let mut c: u128 = 0;
    let mut bc: u128 = 0;
    let mut lc: u128 = 0;
    for i in 0..N {
        c += values[i];
        bc += mul_div_down(values[i], ltv_bps[i], BPS);
        lc += mul_div_down(values[i], lt_bps[i], BPS);
    }
    let mut t: u128 = 0;
    let mut bt: u128 = 0;
    if debt != 0 {
        t = if lc == 0 { MAX } else { mul_div_up(debt, WAD, lc) };
        bt = if bc == 0 { MAX } else { mul_div_up(debt, WAD, bc) };
    }
    let mut e: u128 = 0;
    if (c != 0) & (c > debt) { e = mul_div_down(c - debt, BPS, c); }
    Risk { collateral_usd: c, borrow_capacity_usd: bc, liq_capacity_usd: lc, tension_wad: t, borrow_tension_wad: bt, equity_bps: e }
}

pub fn theta_proof_wad(epoch_move_bps: u128) -> u128 {
    mul_div_down((BPS - epoch_move_bps) * 9_500, WAD, BPS * BPS)
}

/// docs/05 section 4 for one asset, after the Lease USDG has already repaid what it can.
/// Returns (repay in USDG units, seize in asset units).
pub fn reel(
    full_close_tension_wad: u128,
    dust_usd: u128,
    close_factor_bps: u128,
    reel_bonus_bps: u128,
    tension_wad: u128,
    debt_usdg: u128,
    debt_usd_value: u128,
    repay_amount: u128,
    usdg_price_wad: u128,
    usdg_decimals: u8,
    asset_price_wad: u128,
    asset_decimals: u8,
    asset_balance: u128,
) -> (u128, u128) {
    let max_repay = if (tension_wad >= full_close_tension_wad) | (debt_usd_value <= dust_usd) {
        debt_usdg
    } else {
        mul_div_down(debt_usdg, close_factor_bps, BPS)
    };
    let mut repay = if repay_amount < max_repay { repay_amount } else { max_repay };
    let repay_usd = mul_div_down(repay, usdg_price_wad, pow10(usdg_decimals));
    let seize_usd = mul_div_down(repay_usd, BPS + reel_bonus_bps, BPS);
    let mut seize = mul_div_down(seize_usd, pow10(asset_decimals), asset_price_wad);
    if seize > asset_balance {
        seize = asset_balance;
        let seize_value = asset_value(seize, asset_price_wad, asset_decimals);
        let cap_usd = mul_div_up(seize_value, BPS, BPS + reel_bonus_bps);
        repay = mul_div_up(cap_usd, pow10(usdg_decimals), usdg_price_wad);
    }
    (repay, seize)
}

#[test]
fn worked_example_open() {
    // docs/05 section 7: 10 NVDA at 180, 500 USDG, debt 900 USDG, OPEN.
    let nvda = asset_value(10 * WAD, 180 * WAD, 18);
    let usdg = asset_value(500_000_000, WAD, 6);
    let debt = debt_usd(900_000_000, WAD, 6);
    let r = risk([nvda, usdg], [5000, 9500], [6500, 9500], debt);
    assert(r.collateral_usd == 2300 * WAD);
    assert(r.borrow_capacity_usd == 1375 * WAD);
    assert(r.liq_capacity_usd == 1645 * WAD);
    assert(r.equity_bps == 6086);
    assert(r.tension_wad <= theta_proof_wad(300));
}
