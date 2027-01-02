use poseidon::poseidon2::Poseidon2;
use shared::{
    assert_field_end, assert_field_start, blind, CR, DOMAIN_FIELDS, KEY_LIMBS, leaf, LF, MAX_HEADER, PublicKey,
    read_email, REGISTRY_DEPTH, root,
};
use std::hash::sha256_compression;

// Keep these sizes in step with src/receipt-inputs.ts.
/// The start of the body, which holds every detail of the payment. The rest is hashed by the body circuit.
global HEAD_BLOCKS: u32 = 32;
global HEAD: u32 = HEAD_BLOCKS * 64;
global NAME_FIELDS: u32 = 6;
global MAX_NAME: u32 = NAME_FIELDS * 31;
global MAX_SELLER_ID: u32 = 31;
global MAX_INVOICE_NUMBER: u32 = 40;

global START: [u32; 8] =
    [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

/// What the receipt says about the payment.
struct Payment {
    /// Without "acct_", 31 characters to a field.
    seller_id: Field,
    /// As written in the email, so characters outside ASCII are still quoted-printable. The seller chooses it.
    seller_name: [Field; NAME_FIELDS],
    /// The eight digits of 1234-5678.
    receipt_number: Field,
    /// In hundredths of whatever "$" means on this receipt. It does not name the currency.
    amount: Field,
    /// The day of the payment, as the number 20270131.
    date: Field,
}

impl Payment {
    fn commit(self, blinding: Field) -> Field {
        let mut fields = [0; 5 + NAME_FIELDS];
        fields[0] = blinding;
        fields[1] = self.seller_id;
        fields[2] = self.receipt_number;
        fields[3] = self.amount;
        fields[4] = self.date;
        for i in 0..NAME_FIELDS {
            fields[5 + i] = self.seller_name[i];
        }
        Poseidon2::hash(fields, fields.len())
    }
}

/// Proves that Link signed a receipt to an email account, and what the start of its body says about the payment.
/// It is only worth something together with the body proofs, which lead from `state` to `body_hash`.
fn main(
    header: BoundedVec<u8, MAX_HEADER>,
    signature: [u128; KEY_LIMBS],
    pubkey: PublicKey,
    from_index: u32,
    to_index: u32,
    to_length: u32,
    email_index: u32,
    email_length: u32,
    subject_index: u32,
    signature_index: u32,
    body_hash_index: u32,
    head: [u8; HEAD],
    email_blinding: [u8; 32],
    payment_blinding: Field,
    registry_index: Field,
    registry_path: [Field; REGISTRY_DEPTH],
    registry_root: pub Field,
    blinded_email: pub Field,
    payment_commitment: pub Field,
) -> pub ([u32; 8], [u32; 8]) {
    pubkey.verify(header, signature);
    assert(
        root(leaf(link_domain(), pubkey), registry_index, registry_path) == registry_root,
        "Unknown signing key",
    );

    let sender = "from:Link <notifications@link.com>".as_bytes();
    assert_field_start(header, from_index, sender);
    assert_field_end(header, from_index + sender.len());

    let email = read_email(header, "to:".as_bytes(), to_index, to_length, email_index, email_length);
    assert(blind(email, email_length, email_blinding) == blinded_email, "Wrong email");

    let text = Text::new(head);
    assert_layout(text);
    let payment = Payment {
        seller_id: read_seller_id(text),
        seller_name: read_name(text, header, subject_index),
        receipt_number: read_receipt_number(text),
        amount: read_amount(text),
        date: read_date(text),
    };
    assert(payment.commit(payment_blinding) == payment_commitment, "Wrong payment details");

    (hash_head(head), read_body_hash(header, signature_index, body_hash_index))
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
fn read_body_hash(header: BoundedVec<u8, MAX_HEADER>, field_index: u32, index: u32) -> [u32; 8] {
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
global BASE64: [u8; 256] = base64();

comptime fn base64() -> [u8; 256] {
    let mut table = [64; 256];
    let digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".as_bytes();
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
fn hash_head(head: [u8; HEAD]) -> [u32; 8] {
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

/// The plain text part that starts every receipt, with its lines numbered from the start of the body.
/// A seller chooses the name and the statement descriptor. Text with a line break could imitate other lines, so the
/// name has to match the subject, which cannot hold one. Stripe allows 22 characters for the descriptor, which is too
/// few to imitate anything.
struct Text {
    bytes: [u8; HEAD],
    /// How many lines end before each position.
    lines: [u32; HEAD],
}

impl Text {
    /// Joins the lines that quoted-printable encoding split with "=" at the end.
    fn new(head: [u8; HEAD]) -> Self {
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
        let mut lines = [0; HEAD];
        for i in 0..HEAD {
            // Nothing may follow the real text.
            assert((i < length) | (bytes[i] == 0), "Wrong text");
            if i > 0 {
                lines[i] = lines[i - 1] + (bytes[i - 1] == LF) as u32;
            }
        }
        Self { bytes, lines }
    }

    /// The position where a line starts.
    fn line(self, number: u32) -> u32 {
        // Safety: only one position fits both checks.
        let start = unsafe { find_line(self.lines, number) };
        assert(self.lines[start] == number, "Wrong line");
        assert(self.bytes[start - 1] == LF, "Wrong line");
        start
    }

    fn assert_text<let N: u32>(self, index: u32, expected: [u8; N]) {
        for i in 0..N {
            assert(self.bytes[index + i] == expected[i], "This is not a receipt in the expected format");
        }
    }

    fn assert_line<let N: u32>(self, number: u32, expected: [u8; N]) {
        let start = self.line(number);
        self.assert_text(start, expected);
        self.assert_text(start + N, [CR, LF]);
    }

    fn digit(self, index: u32) -> Field {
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

/// Checks the fixed lines of the one layout that Link uses for a payment in English.
fn assert_layout(text: Text) {
    text.assert_line(1, "Content-Type: multipart/alternative;".as_bytes());
    text.assert_line(5, "Content-Type: text/plain;".as_bytes());
    text.assert_line(6, " charset=UTF-8".as_bytes());
    text.assert_line(7, "Content-Transfer-Encoding: quoted-printable".as_bytes());
    text.assert_line(8, []);
    text.assert_text(text.line(11), "View purchase : https://".as_bytes());
    text.assert_line(12, []);
    text.assert_line(13, []);
    text.assert_text(
        text.line(14),
        "You=E2=80=99ll see a charge from LINK=E2=80=8B.=E2=80=8BCOM* ".as_bytes(),
    );
    text.assert_line(15, "Date".as_bytes());
    text.assert_line(16, []);
    text.assert_line(18, []);
    text.assert_line(19, "Payment method".as_bytes());
    text.assert_line(20, []);
    text.assert_line(22, []);
    text.assert_line(23, "Receipt number".as_bytes());
    text.assert_line(24, []);
    text.assert_line(26, []);
    text.assert_line(27, "Invoice number".as_bytes());
    text.assert_line(28, []);
}

/// Reads the seller's name, which has to be the same in the subject `Your Acme receipt`. Otherwise a name with line
/// breaks could fill in a whole receipt of its own.
fn read_name(text: Text, header: BoundedVec<u8, MAX_HEADER>, subject_index: u32) -> [Field; NAME_FIELDS] {
    let subject = "subject:Your ".as_bytes();
    assert_field_start(header, subject_index, subject);
    let in_subject = subject_index + subject.len();
    let start = text.line(9);
    let mut name = [0; NAME_FIELDS];
    let mut inside = true;
    let mut length = 0;
    for i in 0..MAX_NAME {
        let byte = text.bytes[start + i];
        inside &= byte != CR;
        if inside {
            assert(header.get(in_subject + i) == byte, "The subject has another name");
            length += 1;
        }
        name[i / 31] = name[i / 31] * 256 + if inside { byte as Field } else { 0 };
    }
    assert(!inside | (text.bytes[start + MAX_NAME] == CR), "The seller's name is too long");
    assert(length != 0, "The seller has no name");
    text.assert_text(start + length, [CR, LF]);
    let end = " receipt".as_bytes();
    for i in 0..end.len() {
        assert(header.get(in_subject + length + i) == end[i], "The subject has another name");
    }
    assert_field_end(header, in_subject + length + end.len());
    name
}

/// Reads an amount such as `$1,234.50`.
fn read_amount(text: Text) -> Field {
    let start = text.line(10);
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
    text.assert_text(point + 3, [CR, LF]);
    assert(amount != 0, "Nothing was paid");
    amount
}

unconstrained fn find_point(bytes: [u8; HEAD], start: u32) -> u32 {
    let mut length = 0;
    while (length < 12) & (bytes[start + length] != 0x2e) {
        length += 1;
    }
    length
}

/// Reads a day such as `January 9, 2027`.
fn read_date(text: Text) -> Field {
    let start = text.line(17);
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
    text.assert_text(comma + 6, [CR, LF]);
    (year * 100 + month) * 100 + day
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

/// Reads a number such as `1234-5678`.
fn read_receipt_number(text: Text) -> Field {
    let start = text.line(25);
    let mut number = 0;
    for i in 0..9 {
        if i == 4 {
            text.assert_text(start + i, "-".as_bytes());
        } else {
            number = number * 10 + text.digit(start + i);
        }
    }
    text.assert_text(
        start + 9,
        " (Download) (https://dashboard.stripe.com/receipts/invoices/".as_bytes(),
    );
    number
}

/// Reads the Stripe merchant ID from the link to the invoice. Test payments have another word than "live".
fn read_seller_id(text: Text) -> Field {
    let before = " (Download) (https://pay.stripe.com/invoice/acct_".as_bytes();
    let line = text.line(29);
    // Safety: the checks below leave only one position, because the link starts with the first space on the line.
    let link = unsafe { find_link(text.bytes, line, before) };
    assert((link > line) & (link - line <= MAX_INVOICE_NUMBER), "The invoice link is in the wrong place");
    for i in 0..MAX_INVOICE_NUMBER {
        if i < link - line {
            let byte = text.bytes[line + i];
            assert((byte != 0x20) & (byte != LF), "The invoice link is in the wrong place");
        }
    }
    text.assert_text(link, before);
    let start = link + before.len();
    let mut id = 0;
    let mut inside = true;
    let mut length = 0;
    for i in 0..MAX_SELLER_ID {
        let byte = text.bytes[start + i];
        inside &= byte != 0x2f;
        if inside {
            let digit = (byte >= 0x30) & (byte <= 0x39);
            let upper = (byte >= 0x41) & (byte <= 0x5a);
            let lower = (byte >= 0x61) & (byte <= 0x7a);
            assert(digit | upper | lower, "The merchant ID has an unsupported character");
            length += 1;
        }
        id = id * 256 + if inside { byte as Field } else { 0 };
    }
    assert(length > 0, "The merchant ID is missing");
    text.assert_text(start + length, "/live_".as_bytes());
    id
}

unconstrained fn find_link<let N: u32>(bytes: [u8; HEAD], start: u32, link: [u8; N]) -> u32 {
    let mut index = start;
    let mut found = false;
    for i in start..HEAD - N {
        let mut matches = !found;
        for j in 0..N {
            matches &= bytes[i + j] == link[j];
        }
        if matches {
            index = i;
            found = true;
        }
    }
    index
}
