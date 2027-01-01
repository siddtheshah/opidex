# ADR 0004: Email links between Opidex profiles and payments

## Status

Draft, proposed 2026-12-30 and amended 2027-01-01 with a plan for [signing keys](#signing-keys). Not ready to accept: see [Blockers](#blockers). If accepted, it replaces the attestor in [ADR 0002](0002-payment-attestations.md) for Stripe payments. [ADR 0005](0005-symmetric-review-tickets.md) proposes replacing the salted hash and allowing one profile per email account. [ADR 0006](0006-privacy-and-anonymity.md) proposes hiding links and replacing the handle in checkout tags with a code for each seller. [ADR 0008](0008-email-profiles.md) supersedes the parts marked below, and [ADR 0010](0010-email-proofs.md) builds the email proof on localnet.

## Context

- A customer must be able to review a business that does not cooperate.
- A cooperating business should know before the sale which Opidex profile will get the review ticket. A **ticket** is the right to review one payment.
- The chain is the backend. No Opidex server should have to be trusted.

Stripe has no customer-owned record that merchants share. Customer records and their metadata belong to each merchant. The customer's email does reach every merchant that asks for it, so an email account can connect an Opidex profile to a payment:

**Opidex profile ↔ email account ↔ payment**

Email has no profile field where an owner could publish a backlink. Mail providers do sign outgoing messages with DKIM, and a contract can check that signature through a zero-knowledge proof.

## Decision

### Linking an email account

Steps 1 and 3 and the table below are superseded by [ADR 0008](0008-email-profiles.md), because they would show publicly who owns the email account. The message names a hidden commitment instead of the handle, and a relay submits the proof instead of the profile's address.

1. The user sends an email that names their Opidex handle and a one-time value from the contract. Their provider signs it.
2. The browser turns the received copy into a zero-knowledge proof.
3. The profile's address submits the proof. The contract checks it and records the link.

One transaction carries both directions:

| Direction | Evidence |
| --- | --- |
| Profile → email account | The profile's transaction contains a salted hash of the email |
| Email account → profile | The proof shows that the same email account sent a message naming the profile |

- The email itself never goes on-chain. **Superseded by [ADR 0008](0008-email-profiles.md):** the salted hash is now a keyed hash, and the contract does not record whose link it is.
- A profile can link several email accounts. Either side can end a link, and links expire unless renewed.
- An optional relay can receive the email and create the proof. It sees the email, but cannot forge a link. Users can always do this without it.

### Naming the profile in a payment

A customer can add their handle to the email they give at checkout, such as `alice+opx-alice_r@example.com`. Providers that support tags deliver it to `alice@example.com`. The merchant sees which profile the payment names, and nothing else in the checkout changes.

### Claiming a ticket

The rules below for tags and several linked profiles are superseded by [ADR 0008](0008-email-profiles.md): an email account has one claiming profile at a time, so its owner gets the ticket whatever the tag says.

The customer proves that Stripe signed a receipt sent to their linked email account. The proof reveals the business, amount, currency, date, payment key and any Opidex tag, but not the email.

- **Tagged payment**: the ticket goes to the profile in the tag, if that profile is linked to the same email account.
- **No tag, or a tag that doesn't match a linked profile**: any profile linked to that email account can claim it.
- An email account may be linked after the payment, so people can join because of a bad purchase.
- Each payment allows one review, whichever route is used.

A cooperating merchant can also issue a ticket on-chain from its own address, without a receipt. Reviews show which kind of proof they used.

### Signing keys

The contract needs the current DKIM keys of Stripe and each mail provider. These are public keys that each domain publishes in DNS, which a contract cannot read. An on-chain **registry** holds copies of them.

The project owner has decided that Opidex manages the registry first, and that a protocol then opens it to others.

| Phase | Who can add or retire a key | Until |
| --- | --- | --- |
| 1. Managed | Opidex. Independent **watchers** can block a change, but not make one | Full launch |
| 2. Shared | A group of independent signers, such as 3 of 5. Opidex holds at most one place | Phase 3 is proven |
| 3. Open | Anyone who can prove what the domain published | |

The contract allows moving to a later phase, but never back. Phase 2 is required for full launch under [ADR 0009](0009-chains-and-continuity.md#launch-stages).

**Rules in every phase**

- **Public delay**: a new key works 7 days after it is proposed. Anyone can compare it with DNS in that time.
- **Blocking**: two watchers together can stop a pending change. One alone cannot, so a single watcher cannot halt Opidex.
- **Retiring**: this takes the same 7 days. If a key has leaked, whoever manages the registry and two watchers can suspend it at once.
- **No effect on the past**: no change can alter, hide or remove an existing review.
- **Approved domains only**: receipts must be signed by `stripe.com`. A merchant controls the keys of its own domain, so receipts signed by one are not accepted as this kind of proof. Adding a mail provider's domain follows the same steps as adding a key.
- **Replaced keys**: when a domain changes its key, the old one still works for messages dated before the change, until the review deadline in [ADR 0005](0005-symmetric-review-tickets.md) has passed. A leaked key does not get this.
- **Same on every chain**: changes are signed and numbered, and replayed as records under ADR 0009. Each chain counts the delay from when it first saw the change, so nobody can shorten it with an old date.

**If Opidex stops acting in phase 1**, the backup signers named at deployment can publicly request a specific change. If Opidex neither makes nor rejects it within 14 days, they take over and phase 2 begins. Rejecting needs a public reason. Silence alone is not a trigger, because keys can stay the same for years.

**Noticing changes**: a public monitor checks the known keys in DNS several times a day, from several networks, and keeps a dated history. DNS cannot list every key a domain uses, so the app also reports the key name, and nothing else, when a receipt uses one the registry does not have.

**Phase 3** has two possible forms. If a domain signs its DNS with DNSSEC, the contract can check a proof of the key and needs no signers. Otherwise, many independent checkers must agree on what DNS says. Which one works for Stripe is still to be tested.

## Alternatives

- **A code sent by Opidex**: simpler, but everyone must trust the server that checks it.
- **A link clicked in an email from Opidex**: the message carries Opidex's signature, not the user's, so it has the same problem.
- **Proving a logged-in web page (zkTLS)**: usually relies on a third party to witness the session.
- **Reading the user's inbox**: gives Opidex far more private data than it needs.
- **Opidex profile in Stripe customer metadata**: controlled by the merchant and repeated for every merchant. This was the first draft of this ADR.
- **An unsalted hash of the email**: would allow only one profile per email account, but anyone could test guessed emails against it.

- **Independent signers from the start**: removes the early trust in Opidex, but needs a group to be found and organized before the proofs are known to work. This was the rule in the previous draft.
- **Opidex as the permanent manager**: simplest, but pressure on one party could eventually stop all reviews based on receipts.
- **An existing registry, such as ZK Email's**: less to build, and worth testing for phase 3. Opidex would depend on its operators and on it covering Stripe.

## Threats and limits

- **Providers**: a mail provider can forge messages from its own users, and Stripe can forge receipts.
- **Key registry**: a false key allows fake links and reviews. A late update blocks new ones. A leaked old key could be used to forge old receipts.
- **Managed phase**: Opidex could propose a false key, or refuse a real one. The first is stopped only if watchers notice within 7 days. The second can stop all new receipt-based reviews, but not single out one business.
- **Key changes**: messages signed with a new key cannot be used for at least 7 days. Reviews are not urgent, but the review deadline must leave room for this.
- **Several profiles per email account**: the salt hides this. Without a tag, the owner of an email account can choose which of their profiles claims a ticket.
- **Wrong tag**: whoever types the email chooses the tag. The customer can see it on the receipt.
- **Tag support**: some checkouts reject or remove tags, and some providers do not support them.
- **Screening customers**: a tag shows the merchant the customer's handle and public reviews. Tags are optional, and the app must explain this.
- **Payer and email owner**: the ticket goes to the owner of the email account, who may not be the cardholder.
- **Missing receipts**: merchants can turn receipts off or send them from their own domain. Those customers have no one-sided proof under this ADR.
- **Self-reviews**: a merchant can still pay itself.

## Blockers

Each of these could change the decision.

1. **Resent receipts**: a merchant may be able to send a receipt to its own email account and use up the customer's ticket. A resent copy must be distinguishable from the original, or receipts are not safe proof.
2. **Payment identifier**: the signed part of a receipt must contain a stable payment ID. Otherwise one payment could be reviewed twice.
3. **Signed recipient**: the signature must cover the recipient's email, with its tag intact.
4. **Duplicate and hostile tickets**: a merchant's ticket and a receipt for the same payment must count once, and a merchant must not be able to use up its customer's ticket.
5. **Proof speed**: proofs must run in an ordinary browser. If they need a server, it would see the user's email. **Settled for the linking message** by [ADR 0010](0010-email-proofs.md): a claim takes about 15 seconds in desktop Chromium. Receipts are longer and not measured.

## Open questions

- Who are the watchers and backup signers, and how are they replaced?
- How often do Stripe and the main mail providers change keys? The monitor should run for some time before the delay is fixed.
- Does `stripe.com` use DNSSEC?
- How long do links last before renewal?
- Do providers sign messages that users send to themselves? If not, linking without the relay needs a second inbox.

## Consequences

- Stripe reviews no longer depend on an attestor. The mocked attestor stays for localnet.
- The contract needs link records, proof checking and the key registry, so it must be deployed again. [ADR 0001](0001-ethereum-and-arweave.md) allows no owner, so the registry's limited authority changes the trust model. In phase 1 the host holds that authority, limited by the delay and the watchers.
- Checking a proof costs more gas than checking a signature, which matters when choosing the production network.
- On-chain payments need no email. The paying address signs the link itself.
