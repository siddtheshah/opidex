use link::{
    assert_header, Details, Envelope, hash_head, HEAD, PAYMENT, read_amount, read_body_hash, read_date, read_invoice_link,
    read_name, Text,
};
use shared::{
    assert_field_end, assert_field_start, CR, KEY_LIMBS, LF, MAX_HEADER, PublicKey, REGISTRY_DEPTH,
};

global MAX_INVOICE_NUMBER: u32 = 40;

/// Proves that Link signed a receipt to an email account, and what the start of its body says about the payment.
/// It is only worth something together with the body proofs, which lead from the first returned state to the second.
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
    assert(read_payment(head, header, subject_index).commit(details_blinding) == receipt_commitment, "Wrong receipt details");
    (hash_head(head), read_body_hash(header, signature_index, body_hash_index))
}

/// A seller chooses the name and the statement descriptor. Stripe allows 22 characters for the descriptor, which is too
/// few to imitate anything.
fn read_payment(head: [u8; HEAD], header: BoundedVec<u8, MAX_HEADER>, subject_index: u32) -> Details {
    let text = Text::quoted_printable(head);
    assert_layout(text);

    let subject = "subject:Your ".as_bytes();
    assert_field_start(header, subject_index, subject);
    let in_subject = subject_index + subject.len();
    let name = text.line(9);
    // Safety: a name has no line break, so it can only end at the first one.
    let length = unsafe { find_end(text.bytes, name) };
    let seller_name = read_name(text, name, header, in_subject, length);
    text.assert_text(name + length, [CR, LF]);
    let end = " receipt".as_bytes();
    assert_header(header, in_subject + length, end);
    assert_field_end(header, in_subject + length + end.len());

    let (amount, amount_end) = read_amount(text, text.line(10));
    text.assert_text(amount_end, [CR, LF]);
    let (date, date_end) = read_date(text, text.line(17));
    text.assert_text(date_end, [CR, LF]);
    let (seller_id, invoice_id) = read_invoice_link(text, find_invoice(text));
    Details {
        kind: PAYMENT,
        seller_id,
        invoice_id,
        receipt_number: read_receipt_number(text),
        amount,
        date,
        seller_name,
    }
}

unconstrained fn find_end(bytes: [u8; HEAD], start: u32) -> u32 {
    let mut length = 0;
    while (start + length + 1 < HEAD) & (bytes[start + length] != CR) {
        length += 1;
    }
    length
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

/// Finds the merchant ID in the link to the invoice. Only the first link on the line counts.
fn find_invoice(text: Text) -> u32 {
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
    link + before.len()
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
