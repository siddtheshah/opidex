# ADR 0006: Privacy and anonymity

## Status

Draft, proposed 2026-12-30. Not ready to accept: see [Blockers](#blockers). It sets the privacy rules for [ADR 0004](0004-linked-transaction-accounts.md) and [ADR 0005](0005-symmetric-review-tickets.md), which are also drafts. Where they differ, this ADR applies.

## Context

Opidex works better when more payments are reported. A complaint means little without knowing how many payments went well, so every participant gains by showing a high volume.

For a business, that is a sales figure. For an ordinary person, it is a spending history: where they shop, how often and for how much. The records are public and permanent, so a mistake cannot be undone.

Leaving out names is not enough. These would also expose a person's spending:

- one handle shown on all their reviews
- a public link from their account to an email address or wallet
- a transaction from their account for every payment
- a total that changes by the amount of one payment
- reviews that several businesses wrote about them

## Decision

**A business can publish its totals. Nobody's individual payments are published, and what a person spends is never published, even as a total.**

The one exception is a review. It reveals limited details of one payment, because its author chose to post it.

### Who privacy protects against

| Observer | Before the review deadline | After the review deadline |
| --- | --- | --- |
| The other party | Must not learn whether a review was posted | May recognize the author. Preventing this is **not a goal** |
| Everyone else | Must not learn whether a review was posted | Must not learn who the author is, or connect a person's payments |

"Everyone else" includes other businesses, the Opidex host, relays and anyone reading the chain.

### Reporting volume

Payment proofs stay on the user's device. The device adds them up and publishes only a result, with a zero-knowledge proof that it is correct.

| | Payments received | Payments made |
| --- | --- | --- |
| Published by | The business, if it chooses | The payer, if they choose |
| Shows | Number of payments and rounded total, for each currency and quarter | A broad range for the number of payments, such as "50 or more" |
| Never shows | Customers or single payments | Amounts, currencies, dates or businesses |

- Each payment counts once per side. The proof enforces this without identifying the payment.
- A business total is withheld until it covers a minimum number of payments and customers. Otherwise one customer's payment could be worked out from it.
- Corrections wait for the next quarter, so that nobody can compare two versions of a total.
- Leaving payments out is allowed. It only makes the reporter's own record look weaker.
- Rewards, rankings and prompts must never depend on a person revealing what they spent.

### Accounts and links

- Links from a person's account to an email address or wallet are stored in a hidden form. The owner can prove a link without showing it to others.
- A business can make its link public to run an official profile.
- The checkout tag in ADR 0004 becomes a different code for each seller, not the handle. Sellers cannot compare codes to follow a customer.
- Placeholders, sealed entries and volume proofs go through a relay in weekly batches. A person's account never sends a transaction for each payment.

### What an opened review shows

| | Review of a payee | Review of a payer |
| --- | --- | --- |
| Text, week of the payment, kind of proof, whether the party is confirmed | Yes | Yes |
| Currency and rounded amount | Yes | No |
| Author's handle | Only if the author chooses | Never |

- **Never public**: email addresses, the payment ID or a hash that others could match to it, the exact amount and date, and any statement that two reviews share a payment.
- Reviews of payers leave out the author and amount because they would show where that person shops and what they spent.
- Each review carries an **author code** that is the same only for reviews by one author of one profile. Readers can see that ten complaints came from one customer, but cannot follow that customer to another business.
- The proof shows that the rounded amount and week are correct. Reviewed volume adds up rounded amounts, because exact totals would reveal each exact amount.

### On-chain payments

These are already public, and Opidex cannot hide them. It must not make them easier to trace: linking a wallet stays hidden, and the app warns that a review may be matched to a public payment by its week and amount.

## Alternatives

- **Publish every payment without a name**: the easiest to check, but amounts, dates and businesses are often enough to identify someone.
- **Have the host add up payments privately**: simple, but the host would hold everyone's spending history and have to be trusted with it.
- **Show handles on all reviews**: helps readers judge an author, but every review adds to a public trail. The author code covers the main need.
- **Publish payer totals in money**: a stronger signal, but it reveals how much someone spends.
- **Do not count payments made**: the most private, but gives a customer no way to put a complaint about them in context.
- **Add random noise to totals**: hides single payments well, but anyone could blame a bad figure on the noise. It may still be needed for small businesses.

## Threats and limits

- **Fake volume**: hiding customers also hides a business that pays itself. Minimum customer counts help little, because it can create the customers too.
- **Small businesses**: they may never reach the minimum, and their profile will say "volume undisclosed".
- **Known payments**: someone who already knows most of a business's payments can subtract them from its total.
- **The text**: an author can reveal themselves or the other party in what they write.
- **Lookup**: anyone who knows a person's email address can find reviews of them, under ADR 0005.
- **Network traces**: relays, blockchain gateways and the operators in ADR 0005 can see when a device connects.
- **Permanence**: hidden records stay public forever. A future break in the cryptography or a leaked key could expose them.
- **Lost device**: payment proofs kept only on a device are lost with it. A backup must be encrypted by the user.

## Blockers

1. **Private totals**: a prototype must prove a quarter of payments on an ordinary computer, without counting one twice.
2. **Hidden links**: a ticket must be usable without showing which account or address it belongs to, while a claimed address still has only one account.
3. **Seller evidence**: totals need signed proof of each payment, or of the processor's own total. ADR 0005 has the same gap.

## Open questions

- What are the minimum numbers of payments and customers, and how coarse is the rounding?
- Can a business prove enough about its customers to expose fake volume without identifying them?
- Should Stripe's own total be accepted instead of proofs for each payment? It is easier to produce, but someone has to vouch for it.

## Consequences

- The contract must drop the public reviewer address, payment key, exact amount and exact payment date that it stores today. This needs a new deployment.
- Official profiles show totals by quarter, not live figures.
- Ranking works only with rounded totals, ranges and author codes.
- Nobody, including Opidex, can produce a list of a person's payments.
- More of the work happens on the user's device, which makes the app harder to build.
