# ADR 0015: On-chain profile index and score

## Status

Proposed, 2027-01-02. Built for localnet with mocked payments. On that date the project owner decided these points:

- A review adds its profile to an on-chain index and updates its totals.
- A seller pays a fee on sales volume before it counts in the denominator of their score.
- One score combines the complaint rate smoothly with the sales volume, using a statistical distance and no arbitrary confidence level.
- With the same complaints, more volume always gives a lower score.
- Complaints are weighted by the volume they are associated with.
- Lying cannot be ruled out, but it should cost more than it is worth.
- Refunded payments should be grouped separately. That is [designed here](#refunds-not-built), not built.

How to do it is proposed here. It differs from earlier records in these parts:

- [ADR 0007](0007-transaction-reports.md): the score compares amounts instead of numbers of payments, and covers all time instead of a quarter.
- [ADR 0006](0006-privacy-and-anonymity.md): until private volume proofs exist, the attestor adds up the sales. The fee on volume, burned and at one rate for everyone, stays as decided there.
- [ADR 0013](0013-reviews-from-reports.md): scores do not leave out reviews whose author now holds the reviewed email.

## Context

Readers need to find and compare profiles. A number of complaints means little without the sales behind it, and those were not public. The plan was an indexer, a server that rebuilds everything from the chain's history.

## Decision

### The index

The contract keeps a list of profiles and the totals of each. The page reads them in batches, which costs no gas, then filters and sorts on the reader's device. No server takes part.

- The first review of a business or an email adds it to the list. So does the first counted sale. Nobody can stay out.
- When an email belongs to a registered profile, the same review also counts in that profile's totals. The page then shows the profile and hides the email.
- There is one total for each currency and kind of proof. Currencies never mix, and neither do mocked and real payments.

| Total | Changes when |
| --- | --- |
| Number of reviews | A review is posted |
| Reviewed amount: the rounded amounts of the reviewed payments | A review is posted |
| Volume: the rounded amounts of sales that a fee was paid on | The seller pays |

The contract stores these totals and no score, so the formula can change.

### The score

The **complaint rate** is the reviewed amount divided by the volume, within one currency. Alone, it says nothing about how much is behind it: one clean sale and a thousand both give 0%.

**The score is a seller's distance from a perfect record, given what their record shows so far.** It lies between 0% and 100%, and lower is better.

**Every complaint counts by the amount of the payment it is about, never as one complaint.** A complaint about $1,000 weighs as much as ten about $100. Sales count the same way, so both sides of the score use the same unit: $100 of payments is one observation.

1. Before any sale, every true complaint rate p from 0% to 100% is taken as equally likely.
2. A record with complained amount c and volume v, both in observations, turns this into a beta distribution with b = 1 + c and a = 1 + (v − c).
3. A perfect seller has p = 0. The score is the root mean square distance of p from 0:

> score = √(mean² + variance) = √( b(b + 1) ÷ ((a + b)(a + b + 1)) )

The mean carries the complaint rate, and the variance of the beta distribution carries how little is known. The variance shrinks as volume grows, so the two combine smoothly, and no confidence level has to be chosen.

**With the same complaints, more volume always gives a lower score.** The complaints fix b, and volume only raises a, which appears only below the line. The [tests](../../../packages/protocol/test/protocol.test.ts) check this too. Where two scores are too close for the computer's arithmetic to tell apart, the larger volume still ranks first.

| Sales | Complaints, by amount | Plain rate | Score |
| --- | --- | --- | --- |
| None | None | | 57.7% |
| $100 | None | 0% | 40.8% |
| $10,000 | None | 0% | 1.4% |
| $100,000 | None | 0% | 0.14% |
| $10,000 | $100 | 1% | 2.4% |
| $100,000 | $1,000 | 1% | 1.2% |
| $1,000,000 | $10,000 | 1% | 1.0% |
| $1,000,000 | $100,000 | 10% | 10.0% |
| None | $1,000 | | 99.2% |

- **No record**: the same formula gives 57.7%, without a special rule. A new profile therefore ranks behind sellers with a good record and ahead of those with a very bad one.
- **Not paying never helps**: complaints count without any action by the seller, and without volume they push the score from 57.7% towards 100%.
- **Complaints above the volume**: a seller may count only some sales, so c can exceed v. Then a = 1 ÷ (1 + c − v), which continues the formula without a jump and keeps the rule about volume.

Nothing of this is on-chain. The page works it out from the totals, and shows the plain rate and the amounts beside it. The code is in [`score.ts`](../../../packages/protocol/src/score.ts). It rests on two assumptions:

| Assumption | Value | Effect |
| --- | --- | --- |
| Starting point | Every rate equally likely | Decides the score of sellers with little volume, and fades as volume grows |
| One observation | $100 or €100, a first guess | A higher value is stricter on small sellers |

The attestor refuses to start with a currency that has no unit.

**Rounding.** Amounts are rounded to one digit for privacy, which moves a payment by a third at most. Complaints and sales are rounded in the same way, so neither side is favored on average. In a simulation with sales from $10 to $10,000 and a complaint about one in 50, but at least one, 90% of the scores from rounded amounts were within 14% of the exact score for 10 and 100 sales, and within 5% for 1,000. So 2.0% could show as 2.3%. The extreme case needs complaints and other sales just on opposite sides of a rounding step, such as all at $150 and $149. It can nearly double or halve a score.

### Paying for volume

1. The seller names all of their sales so far, by transaction ID, and the email that was paid.
2. The attestor checks that the email received each one, reports those that nobody has reported, and signs one total for each currency. It adds up amounts rounded to one digit, as reviews do. Otherwise a rate would be off even if every sale had a complaint.
3. The profile that holds the email sends the total with the fee. The contract charges only for what is new, and refuses a total that is not higher than the last one. So no sale counts twice.
4. The contract sends the fee to an address that nobody can spend from.

- The rate is a setting of each deployment and cannot change afterwards. Localnet uses 5% as a placeholder. The project owner has not chosen a rate.
- The fee is paid in the chain's own currency. The attestor signs the price together with the total, which is valid for one hour.
- Nobody learns a seller's total from the attestor without knowing the payments.
- Only an email's sales can be counted for now, because no registered profile can claim a business with a merchant ID yet.

### When an email changes hands

| | Reviews | Volume |
| --- | --- | --- |
| New owner | All of them count | All of it counts |
| Last owner | Those so far still count, as in [ADR 0012](0012-profiles-with-several-emails.md) | None of it counts |

If volume stayed behind too, one fee could improve every profile that an email passes through. An owner who claims the email again gets its volume back without paying, and no review counts twice. When a claim expires, both changes happen with the next review or claim.

### What it costs to cheat

| Attack | Cost |
| --- | --- |
| Invented sales to improve the score | The fee, plus what the payment provider keeps. Each halving takes about as much fake volume as all volume before it, so it gets more expensive every time. A new seller gains the most: $10,000 of fake sales bring the score from 57.7% to 1.4%, for a fee of $500 at 5% |
| Invented complaints about a competitor | The full price of each purchase, paid to the competitor. Each counts only for its own amount |
| Many small payments instead of a large one | No gain, because only amounts count |
| Filing a mild complaint about your own sale, to use up its one review | No gain, because every complaint about the same payment weighs the same. The seller also has to hold the email that paid |
| Reviewing yourself, with two profiles or by claiming an email at the right moment | Each review is a complaint that raises the seller's own score, so there is nothing to gain. They stay in the totals |

Leaving out reviews by the current owner would need totals for every author, and would let a claim change a score. Anyone can still find these reviews from the public records.

### Refunds (not built)

A refunded payment should leave the counted volume, and its review should move to a separate refunded group where it stays visible. A seller could otherwise buy from themselves, count the volume and take the money back, or refund a customer to make a complaint vanish.

The totals leave room for this. They are a list with one entry for each currency and kind of proof, and "refunded" can become another part of that key. Claims and releases would then move refunded totals in the same way. It still needs:

- a proof of refund, which the receipt proof work looks into
- a record of which payments a counted volume contains, so that a refund can take out the right amount without showing the payment
- a decision on whether the fee on refunded volume is lost

## Measurements

On a local chain on 2027-01-02, with names of 25 characters and two currencies for every second profile:

| Profiles in one read | Gas | Data |
| --- | --- | --- |
| 500 | 9.7 million | 0.26 MB |
| 1,000 | 20.5 million | 0.53 MB |
| 2,000 | 45.7 million | 1.06 MB |

Reth, one of the common node programs, [allows 50 million gas for a read by default](https://reth.rs/docs/reth_rpc_server_types/constants/gas_oracle/constant.RPC_DEFAULT_GAS_CAP.html), and hosted nodes set their own limits. So one read covers about 2,000 profiles, and the client asks for 1,000 at a time. Ten thousand profiles take ten reads and about 5 MB, twice that as the hex text that nodes send. An indexer can take over beyond that without changing the contract.

| Gas for a review | Before | Now |
| --- | --- | --- |
| First one about a business | 225,000 | 293,000 |
| Each later one | 191,000 | 195,000 |
| First one about an email that a profile holds | 225,000 | 346,000 |
| Each later one | 191,000 | 205,000 |

## Alternatives

- **An indexer at launch**: handles any number of profiles, but readers have to trust or run a server.
- **Profiles add themselves**: badly reviewed ones would stay out.
- **Keep a sorted list on-chain**: the cost grows as scores change.
- **Work out an owner's totals when reading**: saves gas, but one profile with very many emails could make the list unreadable for everyone.
- **A fee on each review**: discourages honest complaints, and [ADR 0006](0006-privacy-and-anonymity.md) already rejects it.
- **Distance from a perfect record, counted in standard deviations**: the first idea, but it ranks backwards. A large seller is more certainly imperfect, so 1,000 observations with 1% complaints end up 3.3 standard deviations from perfect, and a single clean one only 1.4. The score keeps the distance and the beta variance, and adds the variance instead of dividing by it.
- **An upper limit for the true rate**, such as a Wilson score interval or a quantile: needs a confidence level, and nothing in the problem says which one.
- **Mean plus a number of standard deviations**: needs that number. It can also exceed 100%, and with 3 standard deviations more volume can raise the score.
- **The mean alone**: simpler, but leaves out the variance, so it is milder on sellers with little volume.
- **Number of complaints divided by number of sales**: thousands of one-cent sales would improve a score for almost nothing, and a complaint about $10 would hurt as much as one about $10,000.
- **Plain complaint rate**: a seller with one small clean sale would rank above a large one with 0.1%.
- **No score without volume**: a badly reviewed seller could avoid the bottom of the list by not paying.

## Threats and limits

- **Large payments**: one sale of $10,000 counts like 100 sales of $100, although it says less about a seller. Correcting this needs the sum of squared amounts as another total.
- **Starting over**: a seller who scores worse than 57.7% gains by opening a new profile. Reviews of an email or business stay with it, so this also takes a new email or business.
- **Small honest sellers**: they score worse than large ones with the same rate until they have more sales. The page shows the plain rate beside the score for that reason.
- **Old and new**: totals cover all time, so a seller who gets worse keeps a good score for a while.
- **Trust**: the attestor says which sales happened and what the fee is worth in the chain's own currency. A false statement could count volume that never existed, or make the fee tiny.
- **Privacy**: a rise in the published total shows the rounded amount of the new sales. With a single new sale, that is its rounded amount, though not who paid. The attestor sets no minimum yet. [ADR 0006](0006-privacy-and-anonymity.md) wants one, and quarterly totals.
- **Sales still open to review**: a sale can count before its review period ends, so the newest volume has had less time to collect complaints.
- **Payments between two emails of one profile**: they can count as volume, for the same fee as any invented sale.
- **Praise**: still counts as a complaint, as in [ADR 0003](0003-negative-only-through-ranking.md).
- **Totals over several profiles**: a review can count for a past owner and the current one, so adding up profiles counts some payments twice.
- **Mirrored chains**: a volume statement names one chain and expires, and the fee is paid on that chain. [ADR 0009](0009-chains-and-continuity.md) needs a way to carry paid volume to a mirror.

## Consequences

- The contract has to be deployed again. On localnet this happens on every start.
- `reviewedVolume` is gone. The index holds the same amounts.
- Sellers without complaints have a reason to pay: it is the only way to get below 57.7%.
