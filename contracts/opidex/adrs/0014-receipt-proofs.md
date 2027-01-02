# ADR 0014: Proving a payment from its receipt email

## Status

Proposed, 2027-01-02. The circuits and the prover work, but no contract or attestor uses them yet. This builds the receipt check of [ADR 0004](0004-linked-transaction-accounts.md) on the method of [ADR 0010](0010-email-proofs.md).

## Context

Payments are still mocked, and the attestor's word is the only proof that one happened. Opidex cannot count on Stripe to help, but Stripe signs the receipts that it emails to customers.

The project owner decided that the zero-knowledge proof must cover everything, so that nobody has to trust the attestor for the seller or the amount.

One real receipt was examined. It was **sold through Link**, which Stripe calls [Managed Payments](https://docs.stripe.com/payments/managed-payments/how-it-works.md): Link is the merchant of record, and always sends a receipt that the seller cannot turn off.

| | |
| --- | --- |
| Signer | `link.com`, RSA-2048, `relaxed/simple` |
| Signed headers | Date, From, Reply-To, To, Message-ID, Subject, Mime-Version, Content-Type: 617 bytes |
| Customer's email | To |
| Seller, amount, receipt number, day of payment | Only in the plain text at the start of the body |
| Body | 157,920 bytes, mostly two PDFs after the text |

The signature covers one hash of the whole body, so proving any detail means hashing everything after it too. One proof of that size ran out of memory on a computer with 15 GB, and a browser is limited to 4 GB.

## Decision

### What is proven

1. A registered key of `link.com` signed the headers, and the sender is Link's receipt address.
2. The only recipient is the blinded email, the same kind of value as in an email claim. Tagged emails are refused.
3. The signed body starts with the plain text of a receipt for a live payment, in the layout of the real one.
4. That text states the payment behind a **payment commitment**.

The public values are the root of the key registry, the blinded email and the payment commitment. Nothing in them names a chain ([ADR 0009](0009-chains-and-continuity.md)).

The commitment is a Poseidon2 hash of a random blinding, the merchant ID, the receipt number, the amount, the day and the seller's name. Without the blinding, someone could guess these details. Whoever receives them with the blinding can check them.

### Reading the text

Every line is found by its number from the start of the body, and the fixed lines are checked. The seller chooses some of the text, which must not imitate another part of the receipt:

- **Name**: a name with line breaks could fill in a whole receipt for another seller. So the name also has to match the subject, `Your Acme receipt`, where a line break cannot stand.
- **Statement descriptor**: [Stripe allows 22 characters](https://docs.stripe.com/get-started/account/statement-descriptors), too few to imitate the lines that follow.
- **Invoice number**: only the first link on its line counts. A seller who could write a whole link into the number would name another merchant, but Stripe [allows 26 characters](https://docs.stripe.com/api/invoices/update) and the fixed part of the link has 49.

### Several proofs merged into one

| Circuit | Proves | Gates |
| --- | --- | --- |
| `receipt` | The headers, and the first 2,048 bytes of the body | 434,000 |
| `body` | Hashing the next 32,000 bytes | 2,000,000 |
| `join` | Two neighboring `body` or `join` proofs are valid | 1,427,000 |
| `final` | The `receipt` proof and the rest belong together and end in the signed hash | 1,427,000 |

A body of any length works, with more `body` and `join` proofs. Each circuit names the keys of the circuits that it accepts. `join` cannot contain its own key, so it passes the key on as a public value and `final` checks it.

Only the `final` proof leaves the device. The inner proofs are not zero-knowledge, because that makes them faster.

### Measured

The complete proof of the real receipt took about 3 minutes with the command line engine on a cloud computer with four cores. It has five `body` and four `join` proofs.

Hashing alone, with an earlier version that merged all five parts at once, took 151 seconds there and 47 seconds on a MacBook Air (M5). From single steps, the browser engine should need a few minutes on that MacBook. A complete proof in a browser has not been tried.

## Alternatives

- **Let the attestor read the body**: fast, but it could name the wrong seller or amount for a real receipt.
- **Prove only the headers**: they do not name the seller's merchant ID, the amount or the receipt number.
- **One large proof**: needs too much memory.
- **Prove on a server**: it would see the receipt.
- **Newer provers made for hashing**: reported to be far faster, but a contract would need a way to check them.

## Threats and limits

- **Link or Stripe**: whoever holds its key can sign any receipt.
- **The seller's own payments**: a seller can pay itself and get a genuine receipt.
- **Who paid**: the receipt goes to the email given at checkout. Nothing shows that its owner paid.
- **Whose merchant ID**: it comes from the link to the invoice. Only one receipt has been seen, so it is not confirmed that the ID belongs to the seller and not to Link.
- **Currency**: the receipt says only "$". The commitment holds the number as written, so nobody may call it US dollars yet.
- **Layout**: only English receipts for a live payment in "$" are accepted. If Link changes one line, new receipts need a new circuit.
- **Seller names**: names with letters outside ASCII, with `=` or with double spaces are refused, because the subject writes them differently. So are names over 186 characters. A seller could choose such a name to avoid complaints, so this has to be solved before launch.
- **Other emails from Link**: refunds and reminders are expected to have other lines. None has been examined.
- **Refunds**: a receipt does not show a later refund.
- **Receipts from `stripe.com`** are not supported. The project owner decided that Link receipts are enough for now. Every `stripe.com` key found in DNS has 1,024 bits, which these circuits refuse.
- **No audit**: a mistake in the circuits could allow false payments.

## Blockers

1. A second Link receipt from another seller, a refund and a receipt in another currency.
2. Seller names that the subject writes differently.
3. The contract and attestor: a verifier, and a report that opens the commitment.
4. One payment must count once. The receipt number and merchant ID are easy to guess, so the public mark of a used payment needs a secret, as in [ADR 0011](0011-reporting-on-localnet.md).
5. Proving in a browser, with the memory and download that it needs.

## Consequences

- The email claim circuit now shares its checks with the receipt circuit. Its verifier is unchanged.
- The prover downloads about 67 MB of public points the first time.
- `npm test` runs the circuits without proving. Complete proofs have their own command, because they take minutes.
