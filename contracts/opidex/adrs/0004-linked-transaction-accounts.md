# ADR 0004: Email links between Opidex accounts and payments

## Status

Draft, proposed 2026-12-30. Not ready to accept: see [Blockers](#blockers). If accepted, it replaces the attestor in [ADR 0002](0002-payment-attestations.md) for Stripe payments. [ADR 0005](0005-symmetric-review-tickets.md) proposes replacing the salted hash and allowing one account per address. [ADR 0006](0006-privacy-and-anonymity.md) proposes hiding links and replacing the handle in checkout tags with a code for each seller. [ADR 0008](0008-email-profiles.md) settles these differences for email profiles.

## Context

- A customer must be able to review a business that does not cooperate.
- A cooperating business should know before the sale which Opidex account will get the review ticket. A **ticket** is the right to review one payment.
- The chain is the backend. No Opidex server should have to be trusted.

Stripe has no customer-owned record that merchants share. Customer records and their metadata belong to each merchant. The customer's email address does reach every merchant that asks for it, so it can connect an Opidex account to a payment:

**Opidex account ↔ email address ↔ payment**

Email has no profile field where an owner could publish a backlink. Mail providers do sign outgoing messages with DKIM, and a contract can check that signature through a zero-knowledge proof.

## Decision

### Linking an email address

1. The user sends an email that names their Opidex handle and a one-time value from the contract. Their provider signs it.
2. The browser turns the received copy into a zero-knowledge proof.
3. The Opidex account submits the proof. The contract checks it and records the link.

One transaction carries both directions:

| Direction | Evidence |
| --- | --- |
| Account → email | The account's transaction contains a salted hash of the address |
| Email → account | The proof shows that the same address sent a message naming the account |

- The address itself never goes on-chain.
- An account can link several addresses. Either side can end a link, and links expire unless renewed.
- An optional relay can receive the email and create the proof. It sees the address, but cannot forge a link. Users can always do this without it.

### Naming the account in a payment

A customer can add their handle to the address they give at checkout, such as `alice+opx-alice_r@example.com`. Providers that support tags deliver it to `alice@example.com`. The merchant sees which account the payment names, and nothing else in the checkout changes.

### Claiming a ticket

The customer proves that Stripe signed a receipt sent to their linked address. The proof reveals the business, amount, currency, date, payment key and any Opidex tag, but not the address.

- **Tagged payment**: the ticket goes to the account in the tag, if that account is linked to the same address.
- **No tag, or a tag that doesn't match a linked account**: any account linked to that address can claim it.
- An address may be linked after the payment, so people can join because of a bad purchase.
- Each payment allows one review, whichever route is used.

A cooperating merchant can also issue a ticket on-chain from its own account, without a receipt. Reviews show which kind of proof they used.

### Signing keys

The contract needs the current DKIM keys of Stripe and each mail provider. A registry holds them. Changes need several independent signers and a public delay, and cannot affect existing reviews.

## Alternatives

- **A code sent by Opidex**: simpler, but everyone must trust the server that checks it.
- **A link clicked in an email from Opidex**: the message carries Opidex's signature, not the user's, so it has the same problem.
- **Proving a logged-in web page (zkTLS)**: usually relies on a third party to witness the session.
- **Reading the user's inbox**: gives Opidex far more private data than it needs.
- **Opidex account in Stripe customer metadata**: controlled by the merchant and repeated for every merchant. This was the first draft of this ADR.
- **An unsalted hash of the address**: would allow only one account per address, but anyone could test guessed addresses against it.

## Threats and limits

- **Providers**: a mail provider can forge messages from its own users, and Stripe can forge receipts.
- **Key registry**: a false key allows fake links and reviews. A late update blocks new ones. A leaked old key could be used to forge old receipts.
- **Several accounts per address**: the salt hides this. Without a tag, the owner of an address can choose which of their accounts claims a ticket.
- **Wrong tag**: whoever types the address chooses the tag. The customer can see it on the receipt.
- **Tag support**: some checkouts reject or remove tags, and some providers do not support them.
- **Screening customers**: a tag shows the merchant the customer's handle and public reviews. Tags are optional, and the app must explain this.
- **Payer and email owner**: the ticket goes to the owner of the email address, who may not be the cardholder.
- **Missing receipts**: merchants can turn receipts off or send them from their own domain. Those customers have no one-sided proof under this ADR.
- **Self-reviews**: a merchant can still pay itself.

## Blockers

Each of these could change the decision.

1. **Resent receipts**: a merchant may be able to send a receipt to its own address and use up the customer's ticket. A resent copy must be distinguishable from the original, or receipts are not safe proof.
2. **Payment identifier**: the signed part of a receipt must contain a stable payment ID. Otherwise one payment could be reviewed twice.
3. **Signed recipient**: the signature must cover the recipient address, with its tag intact.
4. **Duplicate and hostile tickets**: a merchant's ticket and a receipt for the same payment must count once, and a merchant must not be able to use up its customer's ticket.
5. **Proof speed**: proofs must run in an ordinary browser. If they need a server, it would see the user's email.

## Open questions

- Who signs key registry changes, and how long is the delay?
- How long do links last before renewal?
- Do providers sign messages that users send to themselves? If not, linking without the relay needs a second inbox.

## Consequences

- Stripe reviews no longer depend on an attestor. The mocked attestor stays for localnet.
- The contract needs link records, proof checking and the key registry, so it must be deployed again. [ADR 0001](0001-ethereum-and-arweave.md) allows no owner, so the registry's limited authority changes the trust model.
- Checking a proof costs more gas than checking a signature, which matters when choosing the production network.
- On-chain payments need no email. The paying wallet signs the link itself.
