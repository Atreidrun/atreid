// The field layout of RiskEngine.paramsHash(): 7 global fields, then SLOTS slots of 9 fields.
// Hashed in two levels: Poseidon2(7 globals, then Poseidon2 of each slot's 9 fields).
use crate::hash::hash;
use crate::note::SLOTS;

pub global N_FIELDS: u32 = 7 + SLOTS * 9;
pub global TOP_FIELDS: u32 = 7 + SLOTS;

pub struct Params {
    pub f: [Field; N_FIELDS],
}

impl Params {
    pub fn assert_hash(self, params_hash: Field) {
        let mut top: [Field; TOP_FIELDS] = [0; TOP_FIELDS];
        for i in 0..7 {
            top[i] = self.f[i];
        }
        for s in 0..SLOTS {
            let mut x: [Field; 9] = [0; 9];
            for k in 0..9 {
                x[k] = self.f[7 + s * 9 + k];
            }
            top[7 + s] = hash(x);
        }
        assert(hash(top) == params_hash);
    }

    pub fn min_equity_bps(self) -> u128 { self.f[0] as u128 }
    pub fn max_slippage_bps(self) -> u128 { self.f[1] as u128 }
    pub fn close_factor_bps(self) -> u128 { self.f[2] as u128 }
    pub fn full_close_tension_wad(self) -> u128 { self.f[3] as u128 }
    pub fn dust_usd(self) -> u128 { self.f[4] as u128 }
    pub fn stale_haircut_bps(self) -> u128 { self.f[6] as u128 }

    fn slot(self, s: u32, k: u32) -> Field { self.f[7 + s * 9 + k] }
    pub fn asset(self, s: u32) -> Field { self.slot(s, 0) }
    pub fn enabled(self, s: u32) -> bool { self.slot(s, 1) == 1 }
    pub fn decimals(self, s: u32) -> u8 { self.slot(s, 2) as u8 }
    pub fn ltv_open(self, s: u32) -> u128 { self.slot(s, 3) as u128 }
    pub fn ltv_closed(self, s: u32) -> u128 { self.slot(s, 4) as u128 }
    pub fn lt_open(self, s: u32) -> u128 { self.slot(s, 5) as u128 }
    pub fn lt_closed(self, s: u32) -> u128 { self.slot(s, 6) as u128 }
    pub fn reel_bonus(self, s: u32) -> u128 { self.slot(s, 7) as u128 }
    pub fn max_exposure_usd(self, s: u32) -> u128 { self.slot(s, 8) as u128 }

    /// docs/05 section 5. session_open: state is OPEN and the calendar is fresh.
    /// closed_after_grace: CLOSED past the grace period, or calendar stale.
    pub fn action_params(self, session_open: bool) -> ([u128; SLOTS], [u128; SLOTS]) {
        let mut ltv: [u128; SLOTS] = [0; SLOTS];
        let mut lt: [u128; SLOTS] = [0; SLOTS];
        for s in 0..SLOTS {
            if self.enabled(s) {
                ltv[s] = if session_open { self.ltv_open(s) } else { self.ltv_closed(s) };
                lt[s] = if session_open { self.lt_open(s) } else { self.lt_closed(s) };
            } else {
                lt[s] = self.lt_closed(s);
            }
        }
        (ltv, lt)
    }

    pub fn liquidation_lt(self, closed_after_grace: bool) -> [u128; SLOTS] {
        let mut lt: [u128; SLOTS] = [0; SLOTS];
        for s in 0..SLOTS {
            lt[s] = if (!self.enabled(s)) | closed_after_grace { self.lt_closed(s) } else { self.lt_open(s) };
        }
        lt
    }
}
