mod keys;

use keys::BODY_KEY;

// The sizes that Barretenberg 5.3 uses, and the number that stands for a proof without zero knowledge.
global VERIFICATION_KEY: u32 = 115;
global PROOF: u32 = 410;
global PROOF_TYPE: u32 = 0;

/// A proof that hashing leads from `start` to `end`, made by the body circuit or by this one.
struct Part {
    verification_key: [Field; VERIFICATION_KEY],
    key: Field,
    proof: [Field; PROOF],
    start: [Field; 8],
    end: [Field; 8],
}

impl Part {
    fn verify(self, join_key: Field) {
        assert((self.key == BODY_KEY) | (self.key == join_key), "Unknown circuit");
        let mut public = [0; 17];
        for i in 0..8 {
            public[i] = self.start[i];
            public[9 + i] = self.end[i];
        }
        public[8] = join_key;
        std::verify_proof_with_type(self.verification_key, self.proof, public, self.key, PROOF_TYPE);
    }
}

/// Merges two proofs about neighboring parts of a body into one.
/// This circuit cannot contain its own key, so it passes `join_key` on, and the final circuit checks it.
fn main(start: pub [Field; 8], join_key: pub Field, first: Part, second: Part) -> pub [Field; 8] {
    first.verify(join_key);
    second.verify(join_key);
    assert(first.start == start, "Wrong start");
    assert(first.end == second.start, "The parts are not neighbors");
    second.end
}
