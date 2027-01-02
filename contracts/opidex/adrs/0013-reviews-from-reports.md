# ADR 0013: Reviews backed by payment reports

## Status

Proposed, 2027-01-02. Built for localnet with mocked payments. On that date the project owner decided that a review needs a report from someone who proved control of an email in the payment, that payments between two emails of one profile cannot be reviewed, and that reviews come before real payment proof. How to do it is proposed here.

It replaces the payment record of [ADR 0002](0002-payment-attestations.md), including its 15-minute approval and its public payment key, amount and date. It also changes how `findReport` picks a report in [ADR 0011](0011-reporting-on-localnet.md).

## Context

Until now a review did not use the report of its payment:

- Anyone with a transaction ID could review the payment, whoever made it.
- The review published the exact amount and time, and a payment key that anyone with the transaction ID can work out.
- A profile holding both emails of a payment could review itself.
- If a payment was corrected and then changed back, looking up its report gave the wrong amount.

## Decision

### Who can review

The contract accepts a review only if all of these are true:

1. The payment has a report, and its deadline has not passed.
2. The sender's profile holds the email that paid. That takes the proof of control of [ADR 0010](0010-email-proofs.md).
3. The same profile does not hold the email that was paid.
4. The payment has no review yet.

The proof is asked of whoever reviews. The report itself can come from anyone who knows the transaction ID and can name a side.

Only the side that paid can review for now. Reviews by the side that was paid wait for the open decision about reviews of customers in the [task list](../../../TASKLIST.md). "One payment allows one review" stays true.

### Tickets

The attestor signs a **ticket**, the right to review one payment. It contains:

| Field | Purpose |
| --- | --- |
| Ticket ID | Stops a second review. It is a keyed hash of the payment, so only the attestor can work it out |
| Report ID | The contract checks that this report exists, and takes the deadline from it |
| Profile IDs of both sides | The contract checks who holds them |
| Rounded amount, currency and kind of proof | Shown on the review |

- A ticket names no reviewer and does not expire. A copy is useless to anyone who does not hold the email that paid, and the deadline ends its use.
- Like a report, it names no chain or contract.
- If a payment is corrected, its new report has a new ID but the same ticket ID. So it still allows one review.
- A ticket says how a payment was proven only as a label. Replacing the attestor's word with a proof of the receipt email changes who vouches for a ticket, not who can use it.

The client reports the payment itself if nobody has. It checks the rules above first, so most refused reviews are neither reported nor stored on Arweave. A payment past its deadline is reported, then refused.

### What a review shows

| Before | Now |
| --- | --- |
| Exact amount | One significant digit: $1,280 becomes $1,000, and $645 becomes $600 |
| Exact time of the payment | The week of the payment |
| Payment key, from the transaction ID | Ticket ID |

- The contract refuses an amount with more than one significant digit, so a mistake elsewhere cannot publish an exact one.
- The week comes from the report's deadline, which is public anyway. Publishing a calendar week as well would narrow the date down to a few days, because the two kinds of week start on different days.
- Reviewed volume adds up rounded amounts, as [ADR 0006](0006-privacy-and-anonymity.md) requires.
- The text on Arweave names the ticket ID instead of the payment key. Its format is now `opidex-review/2`.

### Finding a report after a correction

Each version of a payment has its own report, and a repeated report changes nothing on-chain. After a correction is undone, the newest report is therefore not the right one, and the chain alone cannot tell.

`findReport` now asks the attestor which report describes the payment as it is, then reads that one from the chain. If it has not been reported yet, `findReport` returns nothing instead of a wrong amount. Anyone with the transaction ID and the name of a side can still open any report without the attestor, but cannot tell whether it is outdated.

## Alternatives

- **Let the attestor check who holds the email**: keeps the payer's profile ID out of the transaction, but the rule would then depend on the attestor instead of the contract.
- **Use the report ID to stop a second review**: needs no ticket ID, but a corrected payment would allow two reviews.
- **Also refuse emails that the profile held before**: stops someone from releasing an email to review it. But they could as well review first and claim later, and it would silence an honest customer whose old email account now belongs to someone else.
- **Two significant digits**: better totals, but small payments would stay almost exact.
- **Record a report again when it becomes right again**: the order on-chain would then be enough, but every repeated report would show that the second side reported too.

## Threats and limits

- **Reviewing yourself**: someone who keeps two emails in two registered profiles can still do it. So can one profile that releases the email that was paid first, or claims it only after the review. Scores have to leave out reviews whose author now holds the reviewed email.
- **Businesses with a merchant ID**: no registered profile can claim one yet, so an owner who pays their own business is not recognized.
- **The author is public**: the review shows the author's address and handle. The transaction also shows which of their emails paid, as a keyed hash, and which report the review used. [ADR 0006](0006-privacy-and-anonymity.md) wants authors hidden, and [ADR 0005](0005-symmetric-review-tickets.md) wants reviews sealed until the deadline. Neither is built.
- **Reading the report**: whoever knows the transaction ID and either the email or the merchant ID of one side can still open the report, with the exact amount. A merchant ID may not be secret. This does not depend on the review.
- **Corrections after signing**: a ticket signed before a correction, with its report, stays usable until the deadline. The review then shows the old details, or even lands on a payee that was wrong, and the payment cannot be reviewed again. The same goes for a payment that is later cancelled.
- **Small payments**: below ten units of the smallest coin, a rounded amount is exact. Rounding can also be off by up to a third for amounts such as $1.50.
- **Keys**: if the attestor's report key is lost, payments get new ticket IDs and could be reviewed again. Someone who steals the signing key can sign false tickets, but still needs to hold the email each one names.
- **Uploads**: a ticket does not expire, so it can pay for several Arweave uploads.
- **Replay**: tickets and reports are portable, but a review still counts only when sent by its author. [ADR 0009](0009-chains-and-continuity.md) needs a signature from the author instead, and a way to accept a replay after the deadline.

## Consequences

- The contract has to be deployed again. On localnet this happens on every start.
- A customer must claim the email that paid before complaining. That takes one message and one proof a year.
- Mocked payments now have dates relative to today, because old payments can no longer be reviewed.
- The review score in step 4 works with rounded amounts.
