use shared::{
    assert_field_end, assert_field_start, blind, KEY_LIMBS, leaf, MAX_HEADER, PublicKey, read_domain, read_email,
    REGISTRY_DEPTH, root,
};

global CODE_DIGITS: u32 = 62;

/// Proves that a mail provider signed a message from an email account, and that its subject names one claim.
/// The email, the provider and the rest of the message stay private.
fn main(
    header: BoundedVec<u8, MAX_HEADER>,
    signature: [u128; KEY_LIMBS],
    pubkey: PublicKey,
    from_index: u32,
    from_length: u32,
    email_index: u32,
    email_length: u32,
    at_index: u32,
    subject_index: u32,
    blinding: [u8; 32],
    registry_index: Field,
    registry_path: [Field; REGISTRY_DEPTH],
    registry_root: pub Field,
    blinded_email: pub Field,
    claim_code: pub Field,
) {
    pubkey.verify(header, signature);

    let email = read_email(header, "from:".as_bytes(), from_index, from_length, email_index, email_length);
    assert(blind(email, email_length, blinding) == blinded_email, "Wrong email");

    let domain = read_domain(email, email_length, at_index);
    assert(
        root(leaf(domain, pubkey), registry_index, registry_path) == registry_root,
        "Unknown signing key",
    );

    assert(read_claim_code(header, subject_index) == claim_code, "Wrong claim code");
}

/// Reads the code from a subject that is exactly "Opidex claim " and 62 hex digits.
/// Automatic replies change the subject, so they cannot make a claim.
fn read_claim_code(header: BoundedVec<u8, MAX_HEADER>, index: u32) -> Field {
    let prefix = "subject:Opidex claim ".as_bytes();
    assert_field_start(header, index, prefix);
    let start = index + prefix.len();
    let mut code = 0;
    for i in 0..CODE_DIGITS {
        let byte = header.get(start + i);
        let digit = (byte >= 0x30) & (byte <= 0x39);
        let letter = (byte >= 0x61) & (byte <= 0x66);
        assert(digit | letter, "The claim code is not lowercase hex");
        code = code * 16 + byte as Field - if letter { 87 } else { 48 };
    }
    assert_field_end(header, start + CODE_DIGITS);
    code
}
