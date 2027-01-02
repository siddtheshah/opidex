mod keys;

use keys::{BODY_KEY, JOIN_KEY, RECEIPT_KEY, REFUND_KEY};

// The same values as in the join circuit.
global VERIFICATION_KEY: u32 = 115;
global PROOF: u32 = 410;
global PROOF_TYPE: u32 = 0;

/// Proves that Link signed a payment receipt or a refund to an email account, and that it states the details behind the
/// commitment, which also holds which of the two it is. The inner proofs cover the headers with the start of the body,
/// and the rest of the body.
fn main(
    receipt_verification_key: [Field; VERIFICATION_KEY],
    receipt_key: Field,
    receipt_proof: [Field; PROOF],
    rest_verification_key: [Field; VERIFICATION_KEY],
    rest_key: Field,
    rest_proof: [Field; PROOF],
    state: [Field; 8],
    body_hash: [Field; 8],
    registry_root: pub Field,
    blinded_email: pub Field,
    receipt_commitment: pub Field,
) {
    let mut receipt = [0; 19];
    receipt[0] = registry_root;
    receipt[1] = blinded_email;
    receipt[2] = receipt_commitment;
    let mut rest = [0; 17];
    for i in 0..8 {
        receipt[3 + i] = state[i];
        receipt[11 + i] = body_hash[i];
        rest[i] = state[i];
        rest[9 + i] = body_hash[i];
    }
    rest[8] = JOIN_KEY;

    assert((receipt_key == RECEIPT_KEY) | (receipt_key == REFUND_KEY), "Unknown circuit");
    assert((rest_key == BODY_KEY) | (rest_key == JOIN_KEY), "Unknown circuit");
    std::verify_proof_with_type(receipt_verification_key, receipt_proof, receipt, receipt_key, PROOF_TYPE);
    std::verify_proof_with_type(rest_verification_key, rest_proof, rest, rest_key, PROOF_TYPE);
}
