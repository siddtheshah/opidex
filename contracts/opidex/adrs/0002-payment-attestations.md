# ADR 0002: Payment attestations and one review per payment

## Status

Accepted for localnet, 2026-12-30. Revisit before any public deployment.

## Context

A contract cannot see card payments. Something has to check a payment and tell the contract about it, without the seller's cooperation and without publishing the customer's details. The first real source will be Stripe receipts. The proof of concept uses mocked transactions.

## Decision

- Every payment source produces the same record: payment key, entity, reviewer, amount, currency, payment date and proof type.
- The attestor signs that record with EIP-712. The contract accepts only signatures from the attestor address fixed at deployment.
- The signature names the reviewer, the contract and the chain, and expires after 15 minutes.
- The payment key is a hash of the source and transaction ID. The contract accepts each key once.
- The attestor also signs business names, so nobody can open a misleading profile.
- The proof type is stored with the review. Mocked payments are permanently distinguishable from real ones.
- Reviewed volume is totaled per currency and never converted.

## Alternatives

- **Seller-signed invoices**: the seller could refuse to sign.
- **Verifying receipt emails in a zero-knowledge proof**: removes the trusted attestor, but needs a working receipt parser first. This is the preferred long-term direction.
- **An attestor key the host can rotate**: easier recovery, but whoever controls rotation controls who can review.

## Threats and limits

- **Claiming by ID**: the mock treats knowing a transaction ID as proof of being the customer. Sellers know their transaction IDs too, so a real source must require something only the customer holds, such as the signed receipt email.
- **Attestor misuse**: the key holder can invent payments. It cannot change or remove reviews, or reuse a payment.
- **Refusal**: the attestor can decline to sign, which is censorship before publication. Open verification removes this.
- **Linking**: a seller can hash its own transaction IDs and work out which customer wrote a review. The amount and date give this away as well. Reviewers need to be told.
- **Refunds**: the contract does not know about refunds. Whether a refunded customer may still review is undecided.

## Consequences

- Adding a payment source means implementing `PaymentSource`. The contract does not change unless a new proof type is needed.
- Losing or leaking the attestor key requires a new contract.
