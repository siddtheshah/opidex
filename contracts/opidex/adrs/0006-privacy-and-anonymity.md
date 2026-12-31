# ADR 0006: Privacy and anonymity

## Status

Proposed, 2026-12-30. The project owner has agreed the direction, including hidden handles, author codes and fees on volume only. It can be accepted once its [blockers](#blockers) are cleared. It sets the privacy rules for [ADR 0004](0004-linked-transaction-accounts.md) and [ADR 0005](0005-symmetric-review-tickets.md), which are still drafts. Where they differ, this ADR applies.

## Context

Opidex works better when more payments are reported. A complaint means little without knowing how many payments went well, so every participant gains by showing a high volume.

For a business, that is a sales figure. For an ordinary person, it is a spending history: where they shop, how often and for how much. The records are public and permanent, so a mistake cannot be undone.

Leaving out names is not enough. These would also expose a person's spending:

- one handle shown on all their reviews
- a public link from their profile to an email account or address
- a transaction from their address for every payment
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

We assume that neither side of a payment is trying to expose the other to outsiders. Either could do that without Opidex. What Opidex must ensure is that nothing a party publishes through it, such as a business's volume, identifies the counterparty to anyone else.

### Reporting volume

Payment proofs stay on the user's device. The device adds them up and publishes only a result, with a zero-knowledge proof that it is correct. [ADR 0007](0007-transaction-reports.md#4-publish-volume) describes the proof, which counts reports in a public pool.

We assume that an ordinary computer can make this proof for a quarter of payments. If it cannot, the fallback is to publish each payment with its amount rounded and the customer replaced by an author code. That hides who the customer is, but shows more about each payment.

| | Payments received | Payments made |
| --- | --- | --- |
| Published by | The business, if it chooses | The payer, if they choose |
| Shows | Number of payments and rounded total, for each currency and quarter | A broad range for the number of payments, such as "50 or more" |
| Never shows | Customers or single payments | Amounts, currencies, dates or businesses |

- Each payment counts once per side. The proof enforces this without identifying the payment.
- The app withholds a business total until it covers a minimum number of payments and customers. Otherwise outsiders could work out one customer's payment from it. The contract does not enforce this, because the business is assumed to cooperate.
- Corrections wait for the next quarter, so that nobody can compare two versions of a total.
- Leaving payments out is allowed. It only makes the reporter's own record look weaker.
- Rewards, rankings and prompts must never depend on a person revealing what they spent.

### Posting fees

Hiding customers also hides a business that pays itself, so fake volume is made expensive instead of being detected.

- Publishing volume costs a fee. For a business, it is a percentage of the published total. For a payer, it is a fixed amount for each payment in the published range.
- The fee is based only on the published figure, so paying it reveals nothing more.
- The fee is burned. Opidex, its host and its operators never receive it, so nobody profits from accepting fake volume.
- Everyone pays the same rate. The fee never buys a better position, a label or the removal of a review.
- Refunded payments do not count as volume. Otherwise the same money could be used again and again.
- Posting a review has no such fee, because it would discourage complaints. A review already needs a real payment.

The rate must make fake volume cost more than it is worth, but stay low enough that honest businesses still report. Card payments already carry a processing fee, while on-chain payments to oneself cost almost nothing. The two may need different rates.

### Profiles and links

- Links from a person's profile to an email account or address are stored in a hidden form. The owner can prove a link without showing it to others.
- A business can make its link public to run an official profile.
- The checkout tag in ADR 0004 becomes a different code for each seller, not the handle. Sellers cannot compare codes to follow a customer.
- Transaction reports, sealed entries and volume proofs go through a relay in weekly batches. A person's address never sends a transaction for each payment.

### What an opened review shows

| | Review of a payee | Review of a payer |
| --- | --- | --- |
| Text, week of the payment, kind of proof, whether the party is confirmed | Yes | Yes |
| Currency and rounded amount | Yes | No |
| Author's handle | Only if the author chooses | Never |

- **Never public**: emails, the payment ID or a hash that others could match to it, the exact amount and date, and any statement that two reviews share a payment.
- Reviews of payers leave out the author and amount because they would show where that person shops and what they spent.
- Each review carries an **author code** that is the same only for reviews by one author of one profile. Readers can see that ten complaints came from one customer, but cannot follow that customer to another business.
- The proof shows that the rounded amount and week are correct. Reviewed volume adds up rounded amounts, because exact totals would reveal each exact amount.

### On-chain payments

These are already public, and Opidex cannot hide them. It must not make them easier to trace: linking an address stays hidden, and the app warns that a review may be matched to a public payment by its week and amount.

## Alternatives

- **Publish every payment without a name**: the easiest to check, but amounts, dates and businesses are often enough to identify someone.
- **Detect fake volume from customer patterns**: would need the customer data this ADR hides.
- **Pay posting fees to Opidex**: would fund the project, but would also reward it for accepting fake volume.
- **Have the host add up payments privately**: simple, but the host would hold everyone's spending history and have to be trusted with it.
- **Show handles on all reviews**: helps readers judge an author, but every review adds to a public trail. The author code covers the main need.
- **Publish payer totals in money**: a stronger signal, but it reveals how much someone spends.
- **Do not count payments made**: the most private, but gives a customer no way to put a complaint about them in context.
- **Add random noise to totals**: hides single payments well, but anyone could blame a bad figure on the noise. It may still be needed for small businesses.

## Threats and limits

- **Fake volume**: fees set a price but do not make it impossible. A business that gains more than the fee can still buy a better complaint rate.
- **Honest reporting costs money**: businesses with thin margins may report less, which makes their record look worse than it is.
- **A party that breaks the assumption**: a business can still reveal its customers outside Opidex, and a customer can name themselves in a review.
- **Small businesses**: they may never reach the minimum, and their profile will say "volume undisclosed".
- **Known payments**: someone who already knows most of a business's payments can subtract them from its total.
- **The text**: an author can reveal themselves or the other party in what they write.
- **Lookup**: anyone who knows a person's email can find reviews of them, under ADR 0005.
- **Network traces**: relays, blockchain gateways and the operators in ADR 0005 can see when a device connects.
- **Permanence**: hidden records stay public forever. A future break in the cryptography or a leaked key could expose them.
- **Lost device**: payment proofs kept only on a device are lost with it. A backup must be encrypted by the user.

## Blockers

1. **Hidden links**: a ticket must be usable without showing which profile, email account or address it belongs to, while a claimed email account or address still has only one profile.
2. **Seller evidence**: totals need signed proof of each payment, or of the processor's own total. ADR 0005 has the same gap.

## Open questions

- What are the minimum numbers of payments and customers, and how coarse is the rounding?
- What are the posting fee rates, and do card and on-chain payments need different ones?
- How is a fee on a total in dollars or euros charged in the chain's own currency? A price feed would add another party to trust.
- Should Stripe's own total be accepted instead of proofs for each payment? It is easier to produce, but someone has to vouch for it.

## Consequences

- The contract must drop the public reviewer address, payment key, exact amount and exact payment date that it stores today. This needs a new deployment.
- Official profiles show totals by quarter, not live figures.
- Posting fees must stay clear of the product invariant against seller-paid placement. Ranking must not treat the fee itself as a signal.
- Ranking works only with rounded totals, ranges and author codes.
- Nobody, including Opidex, can produce a list of a person's payments.
- More of the work happens on the user's device, which makes the app harder to build.
