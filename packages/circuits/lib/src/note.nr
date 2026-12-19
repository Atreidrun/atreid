// docs/18 sections 4 and 9, plus leaseKeyHash (see DECISIONS.md).
// Field order matches packages/veil/src/notes.ts.
use crate::hash::{h2, hash};

pub global SLOTS: u32 = 32;
/// 1 kind + 4 ids + debt ceiling + SLOTS balances + 12 stats + nonce + salt.
pub global NOTE_FIELDS: u32 = 20 + SLOTS;

pub struct ScoreStats {
    pub first_day: u32,
    pub active_days: u32,
    pub last_active_day: u32,
    pub health_proofs: u32,
    pub peak_equity_usd: u128,
    pub max_drawdown_bps: u32,
    pub equity_start_usd: u128,
    pub equity_now_usd: u128,
    // i128 encoded as a field: value or FR - |value|. Bounded by `assert_i128` below.
    pub net_deposits_usd: Field,
    pub trade_count: u32,
    pub session_breaches: u32,
    pub closed_session_use: u32,
}

impl ScoreStats {
    pub fn fields(self) -> [Field; 12] {
        [
            self.first_day as Field,
            self.active_days as Field,
            self.last_active_day as Field,
            self.health_proofs as Field,
            self.peak_equity_usd as Field,
            self.max_drawdown_bps as Field,
            self.equity_start_usd as Field,
            self.equity_now_usd as Field,
            self.net_deposits_usd,
            self.trade_count as Field,
            self.session_breaches as Field,
            self.closed_session_use as Field,
        ]
    }

    pub fn empty() -> Self {
        ScoreStats {
            first_day: 0,
            active_days: 0,
            last_active_day: 0,
            health_proofs: 0,
            peak_equity_usd: 0,
            max_drawdown_bps: 0,
            equity_start_usd: 0,
            equity_now_usd: 0,
            net_deposits_usd: 0,
            trade_count: 0,
            session_breaches: 0,
            closed_session_use: 0,
        }
    }
}

/// net_deposits_usd must be a valid i128: |x| < 2^127.
pub global I128_BOUND: Field = 170141183460469231731687303715884105728;

pub fn assert_i128(x: Field) {
    assert(x.lt(I128_BOUND) | (-x).lt(I128_BOUND));
}

pub struct AccountNote {
    pub lease_id: Field,
    pub lease_key_hash: Field,
    pub owner_key_hash: Field,
    pub operator_key_hash: Field,
    // Upper bound on the Lease debt in USDG units, refreshed whenever debt is public
    // (borrow, repay, health, withdraw, reel). Lets trade check risk without showing leaseId.
    pub debt_ceiling: u128,
    pub balances: [u128; SLOTS],
    pub stats: ScoreStats,
    pub nonce: u64,
    pub salt: Field,
}

impl AccountNote {
    /// Field order: kind, 4 ids, debt ceiling, balances, stats, nonce, salt (NOTE_FIELDS in all).
    pub fn commitment(self) -> Field {
        let mut f: [Field; NOTE_FIELDS] = [0; NOTE_FIELDS];
        f[0] = 1;
        f[1] = self.lease_id;
        f[2] = self.lease_key_hash;
        f[3] = self.owner_key_hash;
        f[4] = self.operator_key_hash;
        f[5] = self.debt_ceiling as Field;
        for i in 0..SLOTS {
            f[6 + i] = self.balances[i] as Field;
        }
        let s = self.stats.fields();
        for i in 0..12 {
            f[6 + SLOTS + i] = s[i];
        }
        f[18 + SLOTS] = self.nonce as Field;
        f[19 + SLOTS] = self.salt;
        hash(f)
    }

    /// Salts follow a fixed chain so the owner can always rebuild the next note,
    /// whoever made the transition (see DECISIONS.md).
    pub fn next_salt(self) -> Field {
        h2(self.salt, (self.nonce + 1) as Field)
    }
}

/// Debt ceiling with a 1% buffer for interest until the next public refresh, rounded up.
pub fn debt_ceiling_of(debt_usdg: u128) -> u128 {
    crate::risk::mul_div_up(debt_usdg, 10_100, 10_000)
}

/// A trade in flight. Spent by `claim`.
pub struct PendingTrade {
    pub inner: Field,
    pub batch_id: u64,
    pub asset_in: u32,
    pub asset_out: u32,
    pub amount_in: u128,
    pub min_out: u128,
}

impl PendingTrade {
    pub fn commitment(self) -> Field {
        hash([3, self.inner, self.batch_id as Field, self.asset_in as Field, self.asset_out as Field, self.amount_in as Field, self.min_out as Field])
    }
}

pub fn pending_nullifier(lease_secret: Field, inner_nonce: u64) -> Field {
    hash([lease_secret, inner_nonce as Field, 3])
}

pub fn account_nullifier(lease_secret: Field, nonce: u64) -> Field {
    h2(lease_secret, nonce as Field)
}

pub fn lease_key_hash(lease_secret: Field) -> Field {
    hash([lease_secret])
}

pub struct LenderNote {
    pub owner_key_hash: Field,
    pub shares: u128,
    pub salt: Field,
}

impl LenderNote {
    pub fn commitment(self) -> Field {
        hash([2, self.owner_key_hash, self.shares as Field, self.salt])
    }
}

pub fn lender_nullifier(lender_secret: Field, salt: Field) -> Field {
    h2(lender_secret, salt)
}
