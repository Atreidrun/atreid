// herd: none of the 8 sealed component fingerprints of an agent is on the threat list (docs/21 section 4). Reveals the
// agent address, its commitment and the list, and nothing about the components.
use atreid_lib::hash::{h2, h3, hash};

pub global PLACES: u32 = 8;
pub global MAX_THREATS: u32 = 64;
/// "herd.leaf", "herd.manifest" and "herd.list" as field elements, the same constants as HerdGuard.
pub global TAG_LEAF: Field = 0x686572642e6c656166;
pub global TAG_MANIFEST: Field = 0x686572642e6d616e6966657374;
pub global TAG_LIST: Field = 0x686572642e6c697374;

pub fn manifest_commitment(agent: Field, fingerprints: [Field; PLACES], blinds: [Field; PLACES]) -> Field {
    let mut xs: [Field; PLACES + 2] = [0; PLACES + 2];
    xs[0] = TAG_MANIFEST;
    xs[1] = agent;
    for i in 0..PLACES {
        xs[i + 2] = h3(TAG_LEAF, fingerprints[i], blinds[i]);
    }
    hash(xs)
}

pub fn list_hash(season: u64, threats: [Field; MAX_THREATS], count: u32) -> Field {
    let mut acc = h2(TAG_LIST, season as Field);
    for i in 0..MAX_THREATS {
        let next = h2(acc, threats[i]);
        if i < count {
            acc = next;
        }
    }
    acc
}

fn main(
    agent: pub Field,
    commitment: pub Field,
    acc: pub Field,
    count: pub u32,
    fingerprints: [Field; PLACES],
    blinds: [Field; PLACES],
    season: u64,
    threats: [Field; MAX_THREATS],
) {
    assert((count != 0) & (count <= MAX_THREATS));
    // An empty first place would make an empty manifest immune to everything.
    assert(fingerprints[0] != 0);
    assert(manifest_commitment(agent, fingerprints, blinds) == commitment);
    assert(list_hash(season, threats, count) == acc);
    for t in 0..MAX_THREATS {
        if t < count {
            for i in 0..PLACES {
                assert(fingerprints[i] != threats[t]);
            }
        }
    }
}

mod tests {
    use super::{list_hash, main, manifest_commitment, MAX_THREATS, PLACES};

    global AGENT: Field = 0xa11ce;
    global SEASON: u64 = 231;

    fn parts() -> ([Field; PLACES], [Field; PLACES]) {
        ([101, 102, 103, 0, 0, 0, 0, 0], [1, 2, 3, 4, 5, 6, 7, 8])
    }

    fn list(a: Field, b: Field) -> [Field; MAX_THREATS] {
        let mut t: [Field; MAX_THREATS] = [0; MAX_THREATS];
        t[0] = a;
        t[1] = b;
        t
    }

    fn run(agent: Field, count: u32, t: [Field; MAX_THREATS], stated: [Field; MAX_THREATS]) {
        let (f, b) = parts();
        main(agent, manifest_commitment(AGENT, f, b), list_hash(SEASON, t, count), count, f, b, SEASON, stated);
    }

    #[test]
    fn cross_vector() {
        let (f, b) = parts();
        assert(manifest_commitment(AGENT, f, b) == 10510982095522161026733372953039336316040705030567473259330730366217948296224);
        assert(list_hash(SEASON, list(201, 202), 2) == 19644873890249343643663134251967436992147314982136165351363864628808593793968);
    }

    #[test]
    fn proves_immunity() {
        run(AGENT, 2, list(201, 202), list(201, 202));
    }

    #[test]
    fn a_full_list_works() {
        let mut t: [Field; MAX_THREATS] = [0; MAX_THREATS];
        for i in 0..MAX_THREATS {
            t[i] = 1000 + i as Field;
        }
        run(AGENT, MAX_THREATS, t, t);
    }

    #[test(should_fail)]
    fn refuses_a_listed_component() {
        run(AGENT, 2, list(201, 103), list(201, 103));
    }

    #[test(should_fail)]
    fn refuses_a_changed_list() {
        run(AGENT, 2, list(201, 103), list(201, 202));
    }

    #[test(should_fail)]
    fn refuses_a_shorter_list() {
        let (f, b) = parts();
        let t = list(201, 103);
        main(AGENT, manifest_commitment(AGENT, f, b), list_hash(SEASON, t, 2), 1, f, b, SEASON, t);
    }

    #[test(should_fail)]
    fn refuses_another_agent() {
        run(AGENT + 1, 2, list(201, 202), list(201, 202));
    }

    #[test(should_fail)]
    fn refuses_other_components_than_sealed() {
        let (f, b) = parts();
        let t = list(201, 103);
        let mut lie = f;
        lie[2] = 104;
        main(AGENT, manifest_commitment(AGENT, f, b), list_hash(SEASON, t, 2), 2, lie, b, SEASON, t);
    }

    #[test(should_fail)]
    fn refuses_an_empty_manifest() {
        let f: [Field; PLACES] = [0; PLACES];
        let (_, b) = parts();
        let t = list(201, 202);
        main(AGENT, manifest_commitment(AGENT, f, b), list_hash(SEASON, t, 2), 2, f, b, SEASON, t);
    }

    #[test(should_fail)]
    fn refuses_an_empty_list() {
        run(AGENT, 0, list(0, 0), list(0, 0));
    }
}
