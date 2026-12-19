// storm: the note a health proof just created could still pass a health proof in every storm of this week's catalogue
// at one level (docs/20 section 2.5). Reveals the level and nothing about the note, its role or a level that fails.
// It shows no nullifier: the tested commitment is already public next to the Lease ID in that health proof.
use atreid_lib::note::{AccountNote, SLOTS};
use atreid_lib::params::Params;
use atreid_lib::auth::assert_role;
use atreid_lib::hash::hash;
use atreid_lib::risk::{BPS, mul_div_down};
use atreid_lib::transition::{values, liq_risk, theta};

/// "storm.drops" and "storm.catalogue" in ASCII, the same constants as StormDesk.sol and packages/veil/src/storm.ts.
pub global STORM_TAG: Field = 0x73746f726d2e64726f7073;
pub global CAT_TAG: Field = 0x73746f726d2e636174616c6f677565;
pub global STORMS: u32 = 4;
pub global LEVELS: u128 = 4;

pub fn storm_hash(drops: [u128; SLOTS]) -> Field {
    let mut f: [Field; SLOTS + 1] = [0; SLOTS + 1];
    f[0] = STORM_TAG;
    for i in 0..SLOTS {
        f[i + 1] = drops[i] as Field;
    }
    hash(f)
}

pub fn catalogue_hash_of(week: u64, drops: [[u128; SLOTS]; STORMS]) -> Field {
    hash([CAT_TAG, week as Field, storm_hash(drops[0]), storm_hash(drops[1]), storm_hash(drops[2]), storm_hash(drops[3])])
}

/// ceil(drop * level / 4), then the price rounded down: both against the agent. A drop over 100% has no proof.
pub fn shocked(price: u128, drop_bps: u128, level: u8) -> u128 {
    assert(drop_bps <= BPS);
    let shock = mul_div_down(drop_bps * (level as u128) + LEVELS - 1, 1, LEVELS);
    mul_div_down(price, BPS - shock, BPS)
}

fn main(
    lease_id: pub Field,
    commitment: pub Field,
    prices: pub [u128; SLOTS],
    epoch_move_bps: pub u128,
    params_hash: pub Field,
    catalogue_hash: pub Field,
    level: pub u8,
    note: AccountNote,
    signer_secret: Field,
    role: u8,
    params: Params,
    week: u64,
    drops: [[u128; SLOTS]; STORMS],
) {
    params.assert_hash(params_hash);
    assert(note.commitment() == commitment);
    assert(note.lease_id == lease_id);
    assert_role(signer_secret, role, note.owner_key_hash, note.operator_key_hash, true);
    // Without debt every storm passes, so there is nothing to rate.
    assert(note.debt_ceiling != 0);
    assert((level != 0) & (level as u128 <= LEVELS));
    assert(catalogue_hash_of(week, drops) == catalogue_hash);

    let limit = theta(epoch_move_bps);
    for k in 0..STORMS {
        let mut p: [u128; SLOTS] = [0; SLOTS];
        for s in 0..SLOTS {
            p[s] = shocked(prices[s], drops[k][s], level);
        }
        // Closed market thresholds: a storm is always tested at low tide, the stricter case.
        let r = liq_risk(params, values(params, note.balances, p), note.debt_ceiling, p[0], true);
        assert(r.tension_wad <= limit);
    }
}

mod tests {
    use super::{catalogue_hash_of, main, shocked, storm_hash, STORMS};
    use atreid_lib::hash::hash;
    use atreid_lib::note::{AccountNote, ScoreStats, SLOTS};
    use atreid_lib::params::{N_FIELDS, Params, TOP_FIELDS};
    use atreid_lib::risk::WAD;

    global OWNER: Field = 11;
    global OPERATOR: Field = 12;
    global WEEK: u64 = 2977;

    fn key(secret: Field) -> Field {
        atreid_lib::auth::pub_key_hash(secret)
    }

    // The Lease of docs/05 section 7 after a health proof: 10 NVDA at 180, 500 USDG, ceiling 909 USDG.
    fn note() -> AccountNote {
        let mut b: [u128; SLOTS] = [0; SLOTS];
        b[0] = 500_000_000;
        b[1] = 10 * WAD;
        AccountNote { lease_id: 7, lease_key_hash: 1, owner_key_hash: key(OWNER), operator_key_hash: key(OPERATOR), debt_ceiling: 909_000_000, balances: b, stats: ScoreStats::empty(), nonce: 3, salt: 99 }
    }

    fn params() -> Params {
        let mut f: [Field; N_FIELDS] = [0; N_FIELDS];
        let usdg: [Field; 9] = [100, 1, 6, 9500, 9500, 9500, 9500, 0, 0];
        let nvda: [Field; 9] = [101, 1, 18, 5000, 3500, 6500, 5000, 800, 0];
        for k in 0..9 {
            f[7 + k] = usdg[k];
            f[16 + k] = nvda[k];
        }
        Params { f }
    }

    fn params_hash() -> Field {
        let p = params();
        let mut top: [Field; TOP_FIELDS] = [0; TOP_FIELDS];
        for s in 0..SLOTS {
            let mut x: [Field; 9] = [0; 9];
            for k in 0..9 {
                x[k] = p.f[7 + s * 9 + k];
            }
            top[7 + s] = hash(x);
        }
        hash(top)
    }

    fn prices() -> [u128; SLOTS] {
        let mut p: [u128; SLOTS] = [0; SLOTS];
        p[0] = WAD;
        p[1] = 180 * WAD;
        p
    }

    fn storms(worst: u128) -> [[u128; SLOTS]; STORMS] {
        let mut d: [[u128; SLOTS]; STORMS] = [[0; SLOTS]; STORMS];
        d[0][1] = 1000;
        d[1][1] = 3000;
        d[2][1] = worst;
        d[3][1] = 3000;
        d
    }

    fn run(level: u8, n: AccountNote, secret: Field, role: u8) {
        let d = storms(6000);
        main(7, n.commitment(), prices(), 300, params_hash(), catalogue_hash_of(WEEK, d), level, n, secret, role, params(), WEEK, d);
    }

    #[test]
    fn rounds_against_the_agent() {
        assert(shocked(WAD, 1001, 1) == 974_900_000_000_000_000);
        assert(shocked(3, 1000, 4) == 2);
        assert(shocked(WAD, 0, 4) == WAD);
    }

    #[test]
    fn cross_vector() {
        assert(storm_hash(storms(6000)[2]) == 11982469130997304647566758646690173623611215640284512462478714773488857733958);
        assert(catalogue_hash_of(WEEK, storms(6000)) == 12431557945669394239560024899165954933039018416259845801148306910970154999323);
    }

    #[test]
    fn worked_example_passes_levels_1_and_2() {
        run(1, note(), OWNER, 0);
        run(2, note(), OPERATOR, 1);
    }

    #[test(should_fail)]
    fn worked_example_has_no_proof_at_level_3() {
        run(3, note(), OWNER, 0);
    }

    #[test(should_fail)]
    fn refuses_level_0() {
        run(0, note(), OWNER, 0);
    }

    #[test(should_fail)]
    fn refuses_level_5() {
        let mut n = note();
        n.debt_ceiling = 1;
        run(5, n, OWNER, 0);
    }

    #[test(should_fail)]
    fn refuses_a_note_without_debt() {
        let mut n = note();
        n.debt_ceiling = 0;
        run(1, n, OWNER, 0);
    }

    #[test(should_fail)]
    fn refuses_a_stranger_with_the_view_key() {
        run(1, note(), 13, 0);
    }

    #[test(should_fail)]
    fn refuses_another_lease() {
        let n = note();
        let d = storms(6000);
        main(8, n.commitment(), prices(), 300, params_hash(), catalogue_hash_of(WEEK, d), 1, n, OWNER, 0, params(), WEEK, d);
    }

    #[test(should_fail)]
    fn refuses_another_note() {
        let n = note();
        let mut lighter = note();
        lighter.debt_ceiling = 1;
        let d = storms(6000);
        main(7, n.commitment(), prices(), 300, params_hash(), catalogue_hash_of(WEEK, d), 1, lighter, OWNER, 0, params(), WEEK, d);
    }

    #[test(should_fail)]
    fn refuses_milder_storms_than_the_catalogue() {
        let n = note();
        main(7, n.commitment(), prices(), 300, params_hash(), catalogue_hash_of(WEEK, storms(6000)), 3, n, OWNER, 0, params(), WEEK, storms(1000));
    }

    #[test(should_fail)]
    fn refuses_another_week() {
        let n = note();
        let d = storms(6000);
        main(7, n.commitment(), prices(), 300, params_hash(), catalogue_hash_of(WEEK + 1, d), 1, n, OWNER, 0, params(), WEEK, d);
    }

    #[test(should_fail)]
    fn refuses_other_parameters() {
        let n = note();
        let d = storms(6000);
        main(7, n.commitment(), prices(), 300, params_hash() + 1, catalogue_hash_of(WEEK, d), 1, n, OWNER, 0, params(), WEEK, d);
    }

    #[test(should_fail)]
    fn refuses_a_stale_price_on_a_held_asset() {
        let n = note();
        let d = storms(6000);
        let mut p = prices();
        p[1] = 0;
        main(7, n.commitment(), p, 300, params_hash(), catalogue_hash_of(WEEK, d), 1, n, OWNER, 0, params(), WEEK, d);
    }
}
