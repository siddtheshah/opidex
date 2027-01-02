use poseidon::poseidon2::Poseidon2;
use shared::{
    assert_field_end, assert_field_start, blind, CR, DOMAIN_FIELDS, KEY_LIMBS, leaf, LF, MAX_HEADER, PublicKey,
    read_email, REGISTRY_DEPTH, root,
};
use std::hash::sha256_compression;

// Keep these sizes in step with src/receipt-inputs.ts.
/// The start of the body, which holds every detail that is read. The rest is hashed by the body circuit.
global HEAD_BLOCKS: u32 = 32;
pub global HEAD: u32 = HEAD_BLOCKS * 64;
pub global NAME_FIELDS: u32 = 6;
pub global MAX_NAME: u32 = NAME_FIELDS * 31;
global MAX_SELLER_ID: u32 = 31;
global INVOICE_ID: u32 = 31;

global START: [u32; 8] =
    [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

pub global PAYMENT: Field = 1;
pub global REFUND: Field = 2;

/// What an email says about a payment or a refund.
pub struct Details {
    /// `PAYMENT` or `REFUND`, so that one cannot be shown as the other.
    pub kind: Field,
    /// Without "acct_", 31 characters to a field.
    pub seller_id: Field,
    /// The code of the invoice in its link. A payment and its refund shared it in the one pair examined.
    pub invoice_id: Field,
    /// The eight digits of 1234-5678. A refund has its own.
    pub receipt_number: Field,
    /// In hundredths of whatever "$" means in this email. It does not name the currency.
    pub amount: Field,
    /// The day of the payment or refund, as the number 20270131.
    pub date: Field,
    /// As written in the email, so characters outside ASCII are still quoted-printable. The seller chooses it.
    pub seller_name: [Field; NAME_FIELDS],
}

impl Details {
    pub fn commit(self, blinding: Field) -> Field {
        let mut fields = [0; 7 + NAME_FIELDS];
        fields[0] = blinding;
        fields[1] = self.kind;
        fields[2] = self.seller_id;
        fields[3] = self.invoice_id;
        fields[4] = self.receipt_number;
        fields[5] = self.amount;
        fields[6] = self.date;
        for i in 0..NAME_FIELDS {
            fields[7 + i] = self.seller_name[i];
        }
        Poseidon2::hash(fields, fields.len())
    }
}

/// Where the parts of the signed headers are, and who signed them.
pub struct Envelope {
    pub header: BoundedVec<u8, MAX_HEADER>,
    pub signature: [u128; KEY_LIMBS],
    pub pubkey: PublicKey,
    pub from_index: u32,
    pub to_index: u32,
    pub to_length: u32,
    pub email_index: u32,
    pub email_length: u32,
}

impl Envelope {
    /// Checks that Link signed these headers, and that the only recipient is the blinded email.
    pub fn verify(
        self,
        registry_index: Field,
        registry_path: [Field; REGISTRY_DEPTH],
        registry_root: Field,
        email_blinding: [u8; 32],
        blinded_email: Field,
    ) {
        self.pubkey.verify(self.header, self.signature);
        assert(
            root(leaf(link_domain(), self.pubkey), registry_index, registry_path) == registry_root,
            "Unknown signing key",
        );

        let sender = "from:Link <notifications@link.com>".as_bytes();
        assert_field_start(self.header, self.from_index, sender);
        assert_field_end(self.header, self.from_index + sender.len());

        let email = read_email(
            self.header,
            "to:".as_bytes(),
            self.to_index,
            self.to_length,
            self.email_index,
            self.email_length,
        );
        assert(blind(email, self.email_length, email_blinding) == blinded_email, "Wrong email");
    }
}

fn link_domain() -> [Field; DOMAIN_FIELDS] {
    let name = "link.com".as_bytes();
    let mut domain = [0; DOMAIN_FIELDS];
    for i in 0..31 {
        domain[0] = domain[0] * 256 + if i < 8 { name[i] as Field } else { 0 };
    }
    domain
}

/// Reads `bh=` from the DKIM-Signature field. That field is always last and only the signer writes it, so text that
/// a seller put in another field cannot be used instead.
pub fn read_body_hash(header: BoundedVec<u8, MAX_HEADER>, field_index: u32, index: u32) -> [u32; 8] {
    assert(field_index != 0, "Expected other fields before the signature");
    assert_field_start(header, field_index, "dkim-signature:".as_bytes());
    let bytes = header.storage();
    for i in 0..MAX_HEADER {
        let inside = (i >= field_index) & (i < header.len());
        assert(!inside | (bytes[i] != CR), "The signature field is not the last one");
    }
    assert(index > field_index, "The body hash is outside the signature field");
    let tag = "; bh=".as_bytes();
    for i in 0..5 {
        assert(header.get(index + i) == tag[i], "Expected the body hash");
    }
    let start = index + 5;
    assert(header.get(start + 43) == 0x3d, "The body hash has the wrong length");
    assert(header.get(start + 44) == 0x3b, "The body hash has the wrong length");

    // 43 digits of 6 bits are 256 bits and 2 that have to be zero.
    let mut high: Field = 0;
    let mut low: Field = 0;
    for i in 0..43 {
        let digit = BASE64[header.get(start + i) as u32];
        assert(digit != 64, "The body hash is not base64");
        // 21 digits are 126 bits, so the 22nd one is shared between the halves.
        if i < 21 {
            high = high * 64 + digit as Field;
        } else if i == 21 {
            high = high * 4 + (digit >> 4) as Field;
            low = (digit & 15) as Field;
        } else if i < 42 {
            low = low * 64 + digit as Field;
        } else {
            assert(digit & 3 == 0, "The body hash is not base64");
            low = low * 16 + (digit >> 2) as Field;
        }
    }
    let high_words: [u8; 16] = high.to_be_bytes();
    let low_words: [u8; 16] = low.to_be_bytes();
    let mut words = [0; 8];
    for i in 0..4 {
        words[i] = word(high_words, 4 * i);
        words[4 + i] = word(low_words, 4 * i);
    }
    words
}

/// The value of each base64 digit, and 64 for every other character.
global BASE64: [u8; 256] =
    base64("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".as_bytes());
/// The same for the kind of base64 in links.
global BASE64URL: [u8; 256] =
    base64("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".as_bytes());

comptime fn base64(digits: [u8; 64]) -> [u8; 256] {
    let mut table = [64; 256];
    for i in 0..64 {
        table[digits[i] as u32] = i as u8;
    }
    table
}

fn word<let N: u32>(bytes: [u8; N], index: u32) -> u32 {
    let mut result: u32 = 0;
    for i in 0..4 {
        result = result * 256 + bytes[index + i] as u32;
    }
    result
}

/// The state of SHA-256 after the start of the body.
pub fn hash_head(head: [u8; HEAD]) -> [u32; 8] {
    let mut state = START;
    for i in 0..HEAD_BLOCKS {
        let mut block = [0; 16];
        for j in 0..16 {
            block[j] = word(head, 64 * i + 4 * j);
        }
        state = sha256_compression(block, state);
    }
    state
}

/// The plain text part that starts every email, with its lines numbered from the start of the body. A seller chooses
/// some of the text. Text with a line break could imitate other lines, so each circuit has to rule that out.
pub struct Text {
    pub bytes: [u8; HEAD],
    /// How many lines end before each position.
    lines: [u32; HEAD],
}

impl Text {
    /// Joins the lines that quoted-printable encoding split with "=" at the end.
    pub fn quoted_printable(head: [u8; HEAD]) -> Self {
        // Safety: every byte is checked against `head` below.
        let bytes = unsafe { join_lines(head) };
        let mut length = 0;
        let mut skip = 0;
        for i in 0..HEAD {
            let breaks = if i + 2 < HEAD {
                (head[i] == 0x3d) & (head[i + 1] == CR) & (head[i + 2] == LF)
            } else {
                false
            };
            if breaks {
                skip = 3;
            }
            if skip == 0 {
                assert(bytes[length] == head[i], "Wrong text");
                length += 1;
            } else {
                skip -= 1;
            }
        }
        for i in 0..HEAD {
            // Nothing may follow the real text.
            assert((i < length) | (bytes[i] == 0), "Wrong text");
        }
        Self::plain(bytes)
    }

    /// Text that is not encoded.
    pub fn plain(bytes: [u8; HEAD]) -> Self {
        let mut lines = [0; HEAD];
        for i in 1..HEAD {
            lines[i] = lines[i - 1] + (bytes[i - 1] == LF) as u32;
        }
        Self { bytes, lines }
    }

    /// The position where a line starts.
    pub fn line(self, number: u32) -> u32 {
        // Safety: only one position fits both checks.
        let start = unsafe { find_line(self.lines, number) };
        assert(self.lines[start] == number, "Wrong line");
        assert(self.bytes[start - 1] == LF, "Wrong line");
        start
    }

    pub fn assert_text<let N: u32>(self, index: u32, expected: [u8; N]) {
        for i in 0..N {
            assert(self.bytes[index + i] == expected[i], "This email is not in the expected format");
        }
    }

    pub fn assert_line<let N: u32>(self, number: u32, expected: [u8; N]) {
        let start = self.line(number);
        self.assert_text(start, expected);
        self.assert_text(start + N, [CR, LF]);
    }

    pub fn digit(self, index: u32) -> Field {
        let byte = self.bytes[index];
        assert((byte >= 0x30) & (byte <= 0x39), "Expected a digit");
        byte as Field - 48
    }
}

unconstrained fn join_lines(head: [u8; HEAD]) -> [u8; HEAD] {
    let mut bytes = [0; HEAD];
    let mut length = 0;
    let mut i = 0;
    while i < HEAD {
        if (i + 2 < HEAD) & (head[i] == 0x3d) {
            if (head[i + 1] == CR) & (head[i + 2] == LF) {
                i += 3;
                continue;
            }
        }
        bytes[length] = head[i];
        length += 1;
        i += 1;
    }
    bytes
}

unconstrained fn find_line(lines: [u32; HEAD], number: u32) -> u32 {
    let mut start = 1;
    for i in 1..HEAD {
        if lines[i] < number {
            start = i + 1;
        }
    }
    start
}

/// Reads the seller's name, which has to be the same in the subject. A subject cannot hold a line break, so a name with
/// line breaks cannot fill in an email of its own. The caller checks what surrounds the name in both places.
pub fn read_name(
    text: Text,
    start: u32,
    header: BoundedVec<u8, MAX_HEADER>,
    in_subject: u32,
    length: u32,
) -> [Field; NAME_FIELDS] {
    assert(length != 0, "The seller has no name");
    assert(length <= MAX_NAME, "The seller's name is too long");
    let mut name = [0; NAME_FIELDS];
    for i in 0..MAX_NAME {
        let byte = if i < length { text.bytes[start + i] } else { 0 };
        if i < length {
            assert(header.get(in_subject + i) == byte, "The subject has another name");
            assert((byte != CR) & (byte != LF), "The seller's name has a line break");
        }
        name[i / 31] = name[i / 31] * 256 + byte as Field;
    }
    name
}

pub fn assert_header<let N: u32>(header: BoundedVec<u8, MAX_HEADER>, index: u32, expected: [u8; N]) {
    for i in 0..N {
        assert(header.get(index + i) == expected[i], "The subject has another name");
    }
}

/// Reads an amount such as `$1,234.50`, and returns where it ends.
pub fn read_amount(text: Text, start: u32) -> (Field, u32) {
    text.assert_text(start, "$".as_bytes());
    // Safety: the checks below leave only one possible length.
    let whole = unsafe { find_point(text.bytes, start + 1) };
    // Up to 999,999,999.
    assert((whole > 0) & (whole <= 11), "The amount is too long");
    let mut amount = 0;
    for i in 0..11 {
        if i < whole {
            let comma = (whole - i) % 4 == 0;
            if comma {
                assert(i > 0, "The amount is not in the expected format");
                text.assert_text(start + 1 + i, ",".as_bytes());
            } else {
                amount = amount * 10 + text.digit(start + 1 + i);
            }
        }
    }
    let point = start + 1 + whole;
    text.assert_text(point, ".".as_bytes());
    amount = (amount * 10 + text.digit(point + 1)) * 10 + text.digit(point + 2);
    assert(amount != 0, "The amount is zero");
    (amount, point + 3)
}

unconstrained fn find_point(bytes: [u8; HEAD], start: u32) -> u32 {
    let mut length = 0;
    while (length < 12) & (bytes[start + length] != 0x2e) {
        length += 1;
    }
    length
}

/// Reads a day such as `January 9, 2027`, and returns where it ends.
pub fn read_date(text: Text, start: u32) -> (Field, u32) {
    let mut month = 0;
    let mut length = 0;
    for i in 0..12 {
        let mut matches = true;
        for j in 0..10 {
            matches &= (MONTHS[i][j] == 0) | (text.bytes[start + j] == MONTHS[i][j]);
        }
        if matches {
            month = i as Field + 1;
            length = MONTH_LENGTHS[i];
        }
    }
    assert(month != 0, "The date is not in the expected format");
    let first = start + length;
    let mut day = text.digit(first);
    let short = text.bytes[first + 1] == 0x2c;
    if !short {
        day = day * 10 + text.digit(first + 1);
    }
    let comma = first + if short { 1 } else { 2 };
    text.assert_text(comma, ", ".as_bytes());
    let mut year = 0;
    for i in 0..4 {
        year = year * 10 + text.digit(comma + 2 + i);
    }
    ((year * 100 + month) * 100 + day, comma + 6)
}

/// Each name with the space after it, padded with zeros.
global MONTHS: [[u8; 10]; 12] = [
    "January \0\0".as_bytes(),
    "February \0".as_bytes(),
    "March \0\0\0\0".as_bytes(),
    "April \0\0\0\0".as_bytes(),
    "May \0\0\0\0\0\0".as_bytes(),
    "June \0\0\0\0\0".as_bytes(),
    "July \0\0\0\0\0".as_bytes(),
    "August \0\0\0".as_bytes(),
    "September ".as_bytes(),
    "October \0\0".as_bytes(),
    "November \0".as_bytes(),
    "December \0".as_bytes(),
];
global MONTH_LENGTHS: [u32; 12] = [8, 9, 6, 6, 4, 5, 5, 7, 10, 8, 9, 9];

/// Reads the merchant ID and the code of the invoice from the link to an invoice. `start` is the character after
/// "acct_". Test payments have another word than "live".
///
/// What follows "live_" is base64 for `acct_<merchant ID>,_<31 characters>,` and a part that changes with every email.
pub fn read_invoice_link(text: Text, start: u32) -> (Field, Field) {
    let mut seller_id = 0;
    let mut inside = true;
    let mut length = 0;
    for i in 0..MAX_SELLER_ID {
        let byte = text.bytes[start + i];
        inside &= byte != 0x2f;
        if inside {
            assert(is_alphanumeric(byte), "The merchant ID has an unsupported character");
            length += 1;
        }
        seller_id = seller_id * 256 + if inside { byte as Field } else { 0 };
    }
    assert(length > 0, "The merchant ID is missing");
    let live = "/live_".as_bytes();
    text.assert_text(start + length, live);

    let (code, valid) = decode_base64url(text, start + length + live.len());
    let id_start = "acct_".as_bytes();
    for i in 0..5 {
        assert(valid[i] & (code[i] == id_start[i]), "The invoice link has an unknown format");
    }
    for i in 0..MAX_SELLER_ID {
        if i < length {
            assert(valid[5 + i] & (code[5 + i] == text.bytes[start + i]), "The invoice link names another merchant");
        }
    }
    let end = 5 + length;
    assert((code[end] == 0x2c) & (code[end + 1] == 0x5f), "The invoice link has an unknown format");
    let mut invoice_id = 0;
    for i in 0..INVOICE_ID {
        let byte = code[end + 2 + i];
        assert(is_alphanumeric(byte), "The invoice link has an unknown format");
        invoice_id = invoice_id * 256 + byte as Field;
    }
    // The bytes before this one are valid too, because invalid characters stay invalid to the end.
    let last = end + 2 + INVOICE_ID;
    assert(valid[last] & (code[last] == 0x2c), "The invoice link has an unknown format");
    (seller_id, invoice_id)
}

fn is_alphanumeric(byte: u8) -> bool {
    let digit = (byte >= 0x30) & (byte <= 0x39);
    let upper = (byte >= 0x41) & (byte <= 0x5a);
    let lower = (byte >= 0x61) & (byte <= 0x7a);
    digit | upper | lower
}

/// Groups of four characters in the part of an invoice link that is read.
global GROUPS: u32 = 24;

/// Decodes base64 for links, and tells for each byte whether every character up to it was base64.
fn decode_base64url(text: Text, start: u32) -> ([u8; GROUPS * 3], [bool; GROUPS * 3]) {
    let mut bytes = [0; GROUPS * 3];
    let mut valid = [false; GROUPS * 3];
    let mut all = true;
    for i in 0..GROUPS {
        let mut digits = [0; 4];
        for j in 0..4 {
            let digit = BASE64URL[text.bytes[start + 4 * i + j] as u32];
            all &= digit != 64;
            digits[j] = digit & 63;
        }
        bytes[3 * i] = (digits[0] << 2) | (digits[1] >> 4);
        bytes[3 * i + 1] = ((digits[1] & 15) << 4) | (digits[2] >> 2);
        bytes[3 * i + 2] = ((digits[2] & 3) << 6) | digits[3];
        for j in 0..3 {
            valid[3 * i + j] = all;
        }
    }
    (bytes, valid)
}
