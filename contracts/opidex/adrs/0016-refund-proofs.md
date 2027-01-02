# ADR 0016: Proving a refund from its email

## Status

Proposed, 2027-01-02. The circuit and prover work, but no contract or attestor uses them yet. It extends [ADR 0014](0014-receipt-proofs.md), and replaces what its payment commitment holds.

## Context

The project owner asked for proof of refunds, so that refunded transactions can be grouped separately. Otherwise a seller could hide complaints behind refunds, and a competitor could post a complaint and then get its money back.

One real refund email for a sale through Link was compared with the receipt of the same payment:

| | |
| --- | --- |
| Signature | Same key and same signed headers as the receipt |
| Who can have it | The customer, and any email the seller sends it to. The project owner could choose the recipient |
| Merchant ID and invoice | Same as in the receipt |
| Receipt number | Its own. The payment's number is only in the attached PDF |
| Plain text | Another layout, without encoding. One line states the whole refund |

The link to the invoice differs between the two emails only in its last part. Before that, it holds base64 for the merchant ID and a code of 31 letters and digits that is the same in both.

## Decision

### A refund circuit

A fifth circuit, `refund`, takes the place of `receipt` when the email is a refund. It makes the same checks of the signature, sender and recipient. It reads the refund from the plain text, and the name and receipt number from the subject `Your refund from Acme #1234-5678`. The body proofs are the same.

`final` accepts a proof from either circuit, so one verifier is enough for both.

### What ties a refund to its payment

The commitments of payments and refunds now hold the same details in this order: blinding, kind, merchant ID, invoice code, receipt number, amount, day and seller's name.

- **Kind** is fixed by the circuit: 1 for a payment and 2 for a refund. One cannot be shown as the other.
- **Invoice code** was the same for the payment and its refund in the one pair examined, and Stripe appears to generate it. The invoice number is not used, because a seller [can change it](https://docs.stripe.com/api/invoices/update).
- **Receipt number** of a refund tells several refunds of one payment apart.

Whoever opens both commitments can compare them. A refund is **full** if the merchant ID, invoice code and amount match. The circuit accepts any amount, so whoever opens the commitments has to refuse the rest for now, because no partial refund has been examined. A refund must also count for only one payment.

### How refunds should count

These rules are proposed for the score. They belong to the contract, which this record does not change.

- A review stays public after a refund and is marked as refunded.
- The refunded amount leaves the main score and is shown as its own rate. It no longer counts as sales volume.
- Either side can prove a refund later, also after the time for reviews has ended, as long as the signing key is still in the registry. Reviews therefore do not have to wait until refunds are over.
- The group is called "refund issued", because the proof does not show that the money arrived. How a customer can contradict it has to be settled first, see below.

## Alternatives

- **Match the payment's receipt number**: a refund names it only inside a compressed PDF, which is costly to read in a proof.
- **Match the invoice number**: easy to read, but the seller can change it.
- **A separate final circuit for refunds**: the proof itself would show its kind, but the contract would need a second large verifier.
- **Let the seller share access to its Stripe data**: works for every refund, but everyone would have to trust whoever reads it.

## Threats and limits

- **Hidden refunds**: nobody can prove that a payment was *not* refunded. A seller who buys from itself and refunds the money will not show the refund. The fee on volume has to make that expensive.
- **Refunds that are taken back**: a seller [can cancel a card refund within 30 minutes](https://docs.stripe.com/refunds), and a refund can also fail weeks later. The email stays valid. A seller could issue a refund, send itself the email, cancel the refund, and so move a complaint out of the main score for free. **This has to be solved before a refund changes a score.** One way is to let the customer contradict the refund, which moves the complaint back.
- **Card disputes**: the bank returns the money, and no proof of that has been found.
- **Several payments on one invoice**: Stripe [supports this](https://docs.stripe.com/invoicing/partial-payments) for ordinary invoices. Two equal payments would then match the same refund. It is not known whether sales through Link allow it.
- **The invoice code**: it is part of a link that opens the invoice. Whoever opens the commitment learns the code, and it is not known whether the code alone helps to open the invoice.
- **One example**: one refund email was examined, and it was full. Stripe does not document the code in the link. If its format changes, new emails are refused until the circuits are updated.
- **Who sent it**: an automatic copy and one that the seller sent by hand may have other layouts. Only the examined one is accepted.
- **Layout and names**: as in ADR 0014, only English emails about live payments in "$" are accepted, and no names with letters outside ASCII.
- **Counting once**: the same refund email gives a new commitment with every blinding. Whoever opens it has to remember the merchant ID and receipt number.

## Consequences

- The `receipt` and `final` circuits have new verification keys. Nothing used the old ones yet.
- The real refund email took about three and a half minutes to prove on a cloud computer with four cores, and the proof was valid.
- Next come partial refunds, a way for customers to contradict a refund, and accepting refunds in the contract.
