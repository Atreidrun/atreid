// docs/18 section 7.1. Hashed ElGamal of (leaseSecret, viewKey) to the Lantern public key.
// Matches packages/veil/src/encryption.ts: stream_i = H(S.x, S.y, i), tag = H(S.x, S.y, m0, m1).
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, fixed_base_scalar_mul, multi_scalar_mul};
use crate::hash::{h3, hash};

pub struct EscapeCiphertext {
    pub ephemeral_x: Field,
    pub ephemeral_y: Field,
    pub data: [Field; 2],
    pub tag: Field,
}

pub fn assert_escape(
    ct: EscapeCiphertext,
    lantern_x: Field,
    lantern_y: Field,
    lease_secret: Field,
    view_key: Field,
    r: Field,
) {
    assert(r != 0);
    let s_r = EmbeddedCurveScalar::from_field(r);
    let eph = fixed_base_scalar_mul(s_r);
    assert(eph.x == ct.ephemeral_x);
    assert(eph.y == ct.ephemeral_y);
    let l = EmbeddedCurvePoint { x: lantern_x, y: lantern_y };
    let s = multi_scalar_mul([l], [s_r]);
    // Noir 1.0 encodes the point at infinity as the origin.
    assert(!s.is_infinite());
    assert(!l.is_infinite());
    assert(ct.data[0] == lease_secret + h3(s.x, s.y, 0));
    assert(ct.data[1] == view_key + h3(s.x, s.y, 1));
    assert(ct.tag == hash([s.x, s.y, lease_secret, view_key]));
}
