use link::{
    assert_header, Details, Envelope, hash_head, HEAD, read_amount, read_body_hash, read_date, read_invoice_link, read_name,
    REFUND, Text,
};
use shared::{
    assert_field_end, assert_field_start, CR, KEY_LIMBS, MAX_HEADER, PublicKey, REGISTRY_DEPTH,
};

/// Proves that Link signed a refund email, and what the start of its body says about the refund. It takes the same inputs
/// as the receipt circuit, and continues with the same body proofs.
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
    details_blinding: Field,
    registry_index: Field,
    registry_path: [Field; REGISTRY_DEPTH],
    registry_root: pub Field,
    blinded_email: pub Field,
    receipt_commitment: pub Field,
) -> pub ([u32; 8], [u32; 8]) {
    let envelope = Envelope {
        header,
        signature,
        pubkey,
        from_index,
        to_index,
        to_length,
        email_index,
        email_length,
    };
    envelope.verify(registry_index, registry_path, registry_root, email_blinding, blinded_email);
    assert(read_refund(head, header, subject_index).commit(details_blinding) == receipt_commitment, "Wrong receipt details");
    (hash_head(head), read_body_hash(header, signature_index, body_hash_index))
}

/// The text is not encoded, and one line states the refund. A seller chooses only the name in it. The name and the
/// receipt number come from the subject `Your refund from Acme #1234-5678`, where a name cannot add a line break, and
/// whose end is always written by Link.
fn read_refund(head: [u8; HEAD], header: BoundedVec<u8, MAX_HEADER>, subject_index: u32) -> Details {
    let text = Text::plain(head);
    text.assert_line(1, "Content-Type: multipart/alternative;".as_bytes());
    text.assert_line(5, "Content-Type: text/plain;".as_bytes());
    text.assert_line(6, " charset=UTF-8".as_bytes());
    text.assert_line(7, "Content-Transfer-Encoding: 7bit".as_bytes());
    text.assert_line(8, []);
    text.assert_line(9, "Link (https://app.link.com)".as_bytes());
    text.assert_line(10, []);
    text.assert_line(11, "Link".as_bytes());
    text.assert_line(12, []);

    let subject = "subject:Your refund from ".as_bytes();
    assert_field_start(header, subject_index, subject);
    let in_subject = subject_index + subject.len();
    // Safety: the field has to end right after the receipt number, so only one length fits.
    let length = unsafe { find_name_end(header, in_subject) };
    let (receipt_number, subject_end) = read_receipt_number(header, in_subject + length);
    assert_field_end(header, subject_end);

    let before = "Refund from ".as_bytes();
    let start = text.line(13);
    text.assert_text(start, before);
    let name = start + before.len();
    let seller_name = read_name(text, name, header, in_subject, length);
    text.assert_text(name + length, " ".as_bytes());
    let (amount, amount_end) = read_amount(text, name + length + 1);
    let refunded = " Refunded on ".as_bytes();
    text.assert_text(amount_end, refunded);
    let (date, date_end) = read_date(text, amount_end + refunded.len());
    let link = " (invoice illustration [https://stripe-images.s3.amazonaws.com/emails/invoices_invoice_illustration.png]) Download invoice (https://pay.stripe.com/invoice/acct_".as_bytes();
    text.assert_text(date_end, link);
    let (seller_id, invoice_id) = read_invoice_link(text, date_end + link.len());
    Details { kind: REFUND, seller_id, invoice_id, receipt_number, amount, date, seller_name }
}

/// Reads ` #1234-5678` in the subject, and returns where it ends.
fn read_receipt_number(header: BoundedVec<u8, MAX_HEADER>, start: u32) -> (Field, u32) {
    assert_header(header, start, " #".as_bytes());
    let mut number = 0;
    for i in 0..9 {
        let byte = header.get(start + 2 + i);
        if i == 4 {
            assert(byte == 0x2d, "The receipt number is not in the expected format");
        } else {
            assert((byte >= 0x30) & (byte <= 0x39), "Expected a digit");
            number = number * 10 + byte as Field - 48;
        }
    }
    (number, start + 11)
}

unconstrained fn find_name_end(header: BoundedVec<u8, MAX_HEADER>, start: u32) -> u32 {
    let mut end = start;
    while (end + 1 < header.len()) & (header.get(end) != CR) {
        end += 1;
    }
    // ` #1234-5678` has 11 characters.
    if end < start + 11 { 0 } else { end - start - 11 }
}
