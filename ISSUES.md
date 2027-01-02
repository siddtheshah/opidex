# Opidex open findings

These are accepted for the localnet proof of concept and block any public deployment. Each has a task in [TASKLIST.md](TASKLIST.md).

| Finding | Consequence |
| --- | --- |
| One attestor key vouches for every payment | A stolen or misused key can create fake reviews, though it cannot remove real ones |
| The attestor has no rate limits | Anyone who can reach it can guess transaction IDs |
| The relay stores text before the contract accepts the review | One ticket can pay for several uploads |
| Nothing checks that a review is negative | Praise can be published. Ranking will handle it later, under [ADR 0003](contracts/opidex/adrs/0003-negative-only-through-ranking.md) |
| One attestor holds the email hash key and sees every email it is asked about | A leak lets anyone test guessed emails against public profiles, and a loss makes all of them unfindable |
| The attestor says which email belongs to a profile ID | A dishonest or stolen attestor key can connect its own email account to someone else's profile and claim it. The owner can claim it back. See [ADR 0010](contracts/opidex/adrs/0010-email-proofs.md) |
| Only the localnet mail providers are known, apart from Gmail in `npm run localnet:email-test` | Emails from other real providers cannot claim a profile, and the list of signing keys cannot change after deployment |
| The email proof has not been audited | A mistake in the circuit could let someone claim an email account they do not control. One line of the big-number library is patched so that it compiles |
| Someone with two registered profiles, or who releases or claims the second email at the right moment, can review themselves | It only raises their own complaint rate, so scores do not leave these reviews out. See [ADR 0015](contracts/opidex/adrs/0015-profile-index-and-complaint-rate.md) |
| The attestor adds up the sales that count towards a complaint rate, and sets the price for the fee | A stolen or misused key can improve a seller's rate for almost nothing |
| A complaint rate does not adjust for small samples, and refunded sales stay in it | A seller with one counted sale and no complaint ranks above a large seller with very few. Sales that were refunded still improve a rate. See [ADR 0015](contracts/opidex/adrs/0015-profile-index-and-complaint-rate.md) |
| A ticket stays valid after the payment is corrected or cancelled | A review can show outdated details until its deadline |
| Creating email profiles is free and unlimited | Anyone can use up the relay's funds, or create permanent profiles for strangers |
| Reviews of payees known only by email count without the payee's confirmation | Anyone who can pay a stranger could damage their profile. [ADR 0005](contracts/opidex/adrs/0005-symmetric-review-tickets.md) describes the label that is missing |
| The attestor sees both sides of every reported payment, and its signature is the only proof that the payment happened | A stolen or misused key can report payments that never happened. See [ADR 0011](contracts/opidex/adrs/0011-reporting-on-localnet.md) |
| The relay sends each report at once | The time of a report hints at who made it, above all while there are few |
| The contract cannot be upgraded | A bug or a lost attestor key needs a new deployment, with history split across two contracts |
| Localnet addresses are unlocked in anvil | Anyone who can reach the local port can act from any test address |
