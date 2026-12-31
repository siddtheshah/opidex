# ADR 0007: Transaction reports

## Status

Draft, proposed 2026-12-30. Not ready to accept: see [Blockers](#blockers). It defines the first step for the tickets in [ADR 0005](0005-symmetric-review-tickets.md) and the volume figures in [ADR 0006](0006-privacy-and-anonymity.md).

## Context

Tickets, reviews and volume all start from the same fact: a payment happened between two parties. That fact should be recorded once, by either side, without telling anyone else who the parties are.

## Decision

Every payment enters Opidex through one action, **ReportTransaction**. Reviews and volume both refer to the report.

| Step | Who | What others see |
| --- | --- | --- |
| 1. Report | Either party, normally the seller | A payment was reported, with its deadline week |
| 2. Post | Either party, or neither, before the deadline | One of that week's reports got a sealed entry, but not which |
| 3. Open | Anyone, after the deadline | The reviews for that week, as limited by ADR 0006 |
| 4. Publish volume | The seller, if it chooses | At least N payments and V volume in a public pool |

No step is sent from an address connected to a party or to another step. A relay submits each one, because funding a throwaway address could itself reveal its owner.

### 1. Report

- The report holds the payment ID, both parties' profile IDs, the amount, currency and date, all encrypted. It comes with a proof that a real payment matches it and that both parties can decrypt it.
- One report opens a ticket for each side. The other side does not need to act or have a registered profile.
- The seller's software reports every payment automatically. The customer's app also reports every payment it can prove that is missing, not only the bad ones. A seller can read a customer's report, so a report made only to complain would give the complaint away.
- Reporting the same payment twice has no effect. A report with different details does not block the correct one.

**Decryption keys.** Each party derives its key from its own email or address and the payment ID. Someone who has not joined Opidex can therefore still read the report later.

- For card payments, the payment ID is long, random and known only to the parties and the processor. That keeps outsiders out.
- For on-chain payments, the addresses and transaction ID are public, so anyone could derive the key. The key operators from ADR 0005 add a secret, and give it only to someone who proves they control one of the addresses.
- **A key only allows reading.** Each party can usually derive the other's key. Posting a review also needs proof of controlling the email account or address.

### 2. Post

This is the sealed entry from ADR 0005. The author proves that they control one of the email accounts or addresses in one of the week's reports, without showing which.

The contract needs a mark to stop a ticket being used twice. That mark must depend on a secret that only the author has. If it came from the report alone, the other party could calculate it and see that a review was posted. If one side still manages to post twice, the first valid entry counts at opening.

### 3. Open

The entry contains its pointer to the report, encrypted to the deadline. Anyone can open it then, from any address. The author does not have to act and cannot prevent it. If opening were up to the author, they could read the other review first and keep their own hidden.

### 4. Publish volume

The seller proves that a public pool of M reports contains at least N of its own payments, worth at least V. It does not show which ones. N and V are rounded down.

- **How the pool is chosen is not settled.** This draft uses every report with a deadline in that quarter, instead of a list the seller picks. By then, everyone can see how many of the pool's reports were reviewed. A seller choosing its own list could fill it with reviewed payments to make its own record look good. A large pool adds little to the cost of the proof.
- Each report belongs to one quarter, and a proof can count it only once.
- The app publishes only when the pool is much larger than N. In a small pool, outsiders could guess which reports belong to the seller.
- The posting fee in ADR 0006 applies to the published figure.

**Calibration.** The pool shows what is normal, so a profile can compare:

| Figure | Calculation |
| --- | --- |
| Seller's rate | Reviews of the seller as payee ÷ N |
| Pool rate | All reviews of payees in the pool ÷ M |

For example, a seller with 6 reviews in 300 payments has a rate of 2%. If the pool has 500 in 100,000, its rate is 0.5%, and the seller has four times the normal rate. Both figures count only confirmed reviews from the same quarter. Ranking still has to adjust for small samples.

## Alternatives

- **Separate proofs for tickets and volume**: the same payment would be proven twice, and the two could disagree.
- **Only the seller reports**: a dishonest seller would leave out the payments it expects complaints about.
- **The seller chooses the pool**: more flexible, but easy to manipulate, as described above.
- **A random sample as the pool**: works if the seller cannot influence it. It is only needed if a whole quarter is too large.

## Threats and limits

- **Customer reports a missing payment**: the seller can see it. Unless customers' apps report routinely, it hints at a complaint before the deadline.
- **Leaked payment ID**: anyone who has a card payment ID and guesses an email can read that report. This includes the processor.
- **Mixed pools**: complaints are more common in some trades than in others. A mover compared with all sellers may look worse than it is.
- **Polluted pools**: reports of fake payments without reviews lower the pool rate and make every honest seller look worse. The posting fee does not cover this, because it applies only to published volume.
- **Early days**: with few sellers, the pool is mostly one seller's payments. That hides nothing and gives no useful comparison.
- **Permanence**: encrypted reports stay public. If a key leaks later, that report can be read.

## Blockers

1. **Shared payment ID**: both parties must be able to get the same ID from their own evidence. A Stripe receipt may not show the ID the seller sees.
2. **Seller evidence**: the seller needs signed proof of the payment and the customer's email, as in ADR 0005. Without it, a seller could report payments that never happened.
3. **On-chain keys**: the operators must be able to check who controls an address without learning which payment is being reported.

## Open questions

- Is the pool the whole quarter, or a list the seller picks under some limits? The project owner has left this for later.
- Should reports name a trade, so that sellers are compared with similar ones? It would reveal more about each payment.
- Should reporting also carry a small fee, to protect the pool? It would discourage customers from reporting.
- Who pays the relay for routine reports?

## Consequences

- The contract stores encrypted reports, sealed entries and published totals, instead of reviews tied to a visible payment.
- One seller report replaces the separate placeholder for each side in ADR 0005.
- Volume figures and reviews come from the same records, so complaint rates can be checked by anyone.
