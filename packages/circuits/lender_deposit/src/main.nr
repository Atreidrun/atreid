// lender_deposit: binds the shares minted to the pool to a new LenderNote (docs/18 section 10).
use atreid_lib::note::LenderNote;

fn main(shares: pub u128, commitment: pub Field, owner_key_hash: Field, salt: Field) {
    assert(shares != 0);
    assert(owner_key_hash != 0);
    assert(LenderNote { owner_key_hash, shares, salt }.commitment() == commitment);
}
