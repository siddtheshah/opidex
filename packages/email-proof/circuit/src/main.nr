use bignum::{params::BigNumParams, RuntimeBigNum};
use poseidon::poseidon2::Poseidon2;
use sha2::sha256_var;

// These sizes are part of the verification key. Keep them in step with src/registry.ts and src/inputs.ts.
global KEY_BITS: u32 = 2048;
global KEY_LIMBS: u32 = 18;
global MAX_HEADER: u32 = 1024;
global MAX_FROM_VALUE: u32 = 512;
global MAX_EMAIL: u32 = 318;
global DOMAIN_FIELDS: u32 = 9;
global REGISTRY_DEPTH: u32 = 8;

global CR: u8 = 0x0d;
global LF: u8 = 0x0a;
global AT: u8 = 0x40;
global CODE_DIGITS: u32 = 62;

/// An RSA key as 120-bit limbs. `redc` speeds up the arithmetic: 2^(2 * KEY_BITS + 6) / modulus.
struct PublicKey {
    modulus: [u128; KEY_LIMBS],
    redc: [u128; KEY_LIMBS],
}

impl PublicKey {
    /// Checks a DKIM signature (rsa-sha256, exponent 65537) over canonicalized headers.
    fn verify(self, header: BoundedVec<u8, MAX_HEADER>, signature: [u128; KEY_LIMBS]) {
        let hash = sha256_var(header.storage(), header.len());
        let params = BigNumParams::<KEY_LIMBS, KEY_BITS>::new(false, self.modulus, self.redc);
        let mut power = RuntimeBigNum::from_array(params, signature);
        power.validate_in_range();
        let base = power;
        for _ in 0..16 {
            power = power.sqr();
        }
        power = power * base;
        // The library reduces lazily, so without this the result could be the expected value plus the modulus.
        power.validate_in_field();

        // PKCS #1 v1.5: 0x00 0x01, then 0xff bytes, 0x00, the SHA-256 prefix and the hash.
        let expected = padded(hash);
        let actual = power.to_be_bytes();
        for i in 0..KEY_BITS / 8 {
            assert(actual[i] == expected[i], "Wrong signature");
        }
    }
}

/// Every byte is fixed, so a signature cannot hide data in the padding.
fn padded(hash: [u8; 32]) -> [u8; KEY_BITS / 8] {
    let prefix: [u8; 20] = [
        0x00, 0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00,
        0x04, 0x20,
    ];
    let mut message = [0xff; KEY_BITS / 8];
    message[0] = 0x00;
    message[1] = 0x01;
    for i in 0..20 {
        message[KEY_BITS / 8 - 52 + i] = prefix[i];
    }
    for i in 0..32 {
        message[KEY_BITS / 8 - 32 + i] = hash[i];
    }
    message
}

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

    let email = read_from(header, from_index, from_length, email_index, email_length);
    assert(blind(email, email_length, blinding) == blinded_email, "Wrong email");

    let domain = read_domain(email, email_length, at_index);
    assert(
        root(leaf(domain, pubkey), registry_index, registry_path) == registry_root,
        "Unknown signing key",
    );

    assert(read_claim_code(header, subject_index) == claim_code, "Wrong claim code");
}

/// Checks that a header field starts at `index`. Relaxed canonicalization ends each field with one CRLF.
fn assert_field_start<let N: u32>(header: BoundedVec<u8, MAX_HEADER>, index: u32, name: [u8; N]) {
    if index != 0 {
        assert(header.get(index - 2) == CR, "Not the start of a header field");
        assert(header.get(index - 1) == LF, "Not the start of a header field");
    }
    for i in 0..N {
        assert(header.get(index + i) == name[i], "Wrong header field");
    }
}

/// Checks that a header field ends at `index`. The DKIM-Signature field is always last, so another field follows.
fn assert_field_end(header: BoundedVec<u8, MAX_HEADER>, index: u32) {
    assert(header.get(index) == CR, "Not the end of a header field");
    assert(header.get(index + 1) == LF, "Not the end of a header field");
    let next = header.get(index + 2);
    assert((next != 0x20) & (next != 0x09), "The header field continues");
}

/// Reads the sender from `from:name@host` or `from:Any Name <name@host>`, in lowercase and padded with zeros.
fn read_from(
    header: BoundedVec<u8, MAX_HEADER>,
    from_index: u32,
    from_length: u32,
    email_index: u32,
    email_length: u32,
) -> [u8; MAX_EMAIL] {
    assert(from_length <= MAX_FROM_VALUE, "The sender field is too long");
    assert(email_length <= MAX_EMAIL, "The email is too long");
    assert_field_start(header, from_index, "from:".as_bytes());
    let start = from_index + 5;
    let end = start + from_length;
    assert_field_end(header, end);
    for i in 0..MAX_FROM_VALUE {
        if i < from_length {
            assert(header.get(start + i) != CR, "The sender field has a line break");
        }
    }

    assert_only_sender(header, start, email_index - 1, email_index != start);

    // The email has to end the field, so a display name that looks like an email cannot be used instead.
    let email_end = email_index + email_length;
    let bare = (email_index == start) & (email_end == end);
    if !bare {
        assert(email_index > start, "The email is outside the sender field");
        assert(email_end + 1 == end, "The email does not end the sender field");
        assert(header.get(email_index - 1) == 0x3c, "Expected < before the email");
        assert(header.get(email_end) == 0x3e, "Expected > after the email");
    }

    let mut email = [0; MAX_EMAIL];
    for i in 0..MAX_EMAIL {
        if i < email_length {
            email[i] = EMAIL_CHARS[header.get(email_index + i) as u32];
            assert(email[i] != 0, "The email has an unsupported character");
        }
    }
    email
}

/// Checks that the message has one sender field, and that no other sender stands in it before the "<" at `bracket`.
/// Otherwise someone could add a second sender, and prove control of an email account that is not theirs.
fn assert_only_sender(header: BoundedVec<u8, MAX_HEADER>, start: u32, bracket: u32, has_name: bool) {
    let bytes = header.storage();
    let name = "from:".as_bytes();
    let mut fields = 0;
    for i in 0..MAX_HEADER - 5 {
        let mut starts = if i == 0 { true } else { bytes[i - 1] == LF };
        for j in 0..5 {
            starts &= bytes[i + j] == name[j];
        }
        fields += starts as u32;
    }
    assert(fields == 1, "Expected one sender field");

    if has_name {
        let mut quoted = false;
        let mut escaped = false;
        for i in 0..MAX_FROM_VALUE {
            let index = start + i;
            if index < bracket {
                let byte = header.get(index);
                assert(quoted | !SEPARATORS[byte as u32], "Expected one sender");
                let is_quote = (byte == 0x22) & !escaped;
                escaped = (byte == 0x5c) & !escaped;
                quoted = quoted != is_quote;
            }
        }
        assert(!quoted, "The sender name has an open quote");
    }
}

/// Characters with a special meaning in a sender field, unless they are quoted.
global SEPARATORS: [bool; 256] = separators();

comptime fn separators() -> [bool; 256] {
    let mut table = [false; 256];
    let symbols = "<>,:;()@\\".as_bytes();
    for i in 0..9 {
        table[symbols[i] as u32] = true;
    }
    table
}

/// Maps the characters that an Opidex profile can have to lowercase, and every other one to zero.
/// A tagged email can belong to someone else, so "+" is not allowed.
global EMAIL_CHARS: [u8; 256] = email_chars();

comptime fn email_chars() -> [u8; 256] {
    let mut table = [0; 256];
    for i in 0..26 {
        table[0x41 + i] = 0x61 + i as u8;
        table[0x61 + i] = 0x61 + i as u8;
    }
    for i in 0..10 {
        table[0x30 + i] = 0x30 + i as u8;
    }
    let symbols = "!#$%&'*/=?^_`{|}~-.@".as_bytes();
    for i in 0..20 {
        table[symbols[i] as u32] = symbols[i];
    }
    table
}

/// Hides the email behind a random value. The top byte is dropped to fit one field.
fn blind(email: [u8; MAX_EMAIL], length: u32, blinding: [u8; 32]) -> Field {
    let mut message = [0; 32 + MAX_EMAIL];
    for i in 0..32 {
        message[i] = blinding[i];
    }
    for i in 0..MAX_EMAIL {
        message[32 + i] = email[i];
    }
    let digest = sha256_var(message, 32 + length);
    let mut result = 0;
    for i in 1..32 {
        result = result * 256 + digest[i] as Field;
    }
    result
}

/// Packs what follows the only "@", 31 characters to a field.
fn read_domain(email: [u8; MAX_EMAIL], length: u32, at_index: u32) -> [Field; DOMAIN_FIELDS] {
    let mut count = 0;
    for i in 0..MAX_EMAIL {
        count += (email[i] == AT) as u32;
    }
    assert(count == 1, "Expected one @");
    assert(email[at_index] == AT, "Expected @ before the domain");

    let mut domain = [0; DOMAIN_FIELDS];
    for i in 0..DOMAIN_FIELDS {
        for j in 0..31 {
            let index = at_index + 1 + i * 31 + j;
            let byte = if index < length { email[index] } else { 0 };
            domain[i] = domain[i] * 256 + byte as Field;
        }
    }
    domain
}

/// One entry of the key registry: this key may sign for senders at this domain.
/// It covers `redc` too, because signature checks are only sound with the right one.
fn leaf(domain: [Field; DOMAIN_FIELDS], pubkey: PublicKey) -> Field {
    let mut fields = [0; DOMAIN_FIELDS + 2 * KEY_LIMBS];
    for i in 0..DOMAIN_FIELDS {
        fields[i] = domain[i];
    }
    for i in 0..KEY_LIMBS {
        fields[DOMAIN_FIELDS + i] = pubkey.modulus[i] as Field;
        fields[DOMAIN_FIELDS + KEY_LIMBS + i] = pubkey.redc[i] as Field;
    }
    Poseidon2::hash(fields, fields.len())
}

fn root(leaf: Field, index: Field, path: [Field; REGISTRY_DEPTH]) -> Field {
    let bits: [bool; REGISTRY_DEPTH] = index.to_le_bits();
    let mut node = leaf;
    for i in 0..REGISTRY_DEPTH {
        let pair = if bits[i] { [path[i], node] } else { [node, path[i]] };
        node = Poseidon2::hash(pair, 2);
    }
    node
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
