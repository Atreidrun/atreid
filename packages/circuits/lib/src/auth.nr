// Key authority: the prover knows a Grumpkin secret whose public key hashes to the stored key hash.
use std::embedded_curve_ops::{EmbeddedCurveScalar, fixed_base_scalar_mul};
use crate::hash::h2;

pub fn pub_key_hash(secret: Field) -> Field {
    assert(secret != 0);
    let p = fixed_base_scalar_mul(EmbeddedCurveScalar::from_field(secret));
    h2(p.x, p.y)
}

pub fn assert_key(secret: Field, key_hash: Field) {
    assert(key_hash != 0);
    assert(pub_key_hash(secret) == key_hash);
}

/// Role of the signer for a transition.
pub global ROLE_OWNER: u8 = 0;
pub global ROLE_OPERATOR: u8 = 1;

/// Owner may always act. Operator only where `operator_allowed` and only while not cut.
pub fn assert_role(secret: Field, role: u8, owner_key_hash: Field, operator_key_hash: Field, operator_allowed: bool) {
    if role == ROLE_OWNER {
        assert_key(secret, owner_key_hash);
    } else {
        assert(role == ROLE_OPERATOR);
        assert(operator_allowed);
        assert_key(secret, operator_key_hash);
    }
}
