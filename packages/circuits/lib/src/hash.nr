use poseidon::poseidon2::Poseidon2;

pub fn h2(a: Field, b: Field) -> Field {
    Poseidon2::hash([a, b], 2)
}

pub fn h3(a: Field, b: Field, c: Field) -> Field {
    Poseidon2::hash([a, b, c], 3)
}

pub fn hash<let N: u32>(xs: [Field; N]) -> Field {
    Poseidon2::hash(xs, N)
}
