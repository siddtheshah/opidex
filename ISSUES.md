# Opidex open findings

These are accepted for the localnet proof of concept and block any public deployment. Each has a task in [TASKLIST.md](TASKLIST.md).

| Finding | Consequence |
| --- | --- |
| Knowing a transaction ID is enough to claim it | A seller knows its own transaction IDs, so it could use up a customer's review right |
| One attestor key vouches for every payment | A stolen or misused key can create fake reviews, though it cannot remove real ones |
| The attestor has no rate limits | Anyone who can reach it can guess transaction IDs |
| The relay stores text before the contract accepts the review | One valid attestation can pay for several uploads until it expires |
| Nothing checks that a review is negative | Praise can be published. Ranking will handle it later, under [ADR 0003](contracts/opidex/adrs/0003-negative-only-through-ranking.md) |
| One attestor holds the email hash key and sees every email it is asked about | A leak lets anyone test guessed emails against public profiles, and a loss makes all of them unfindable |
| Mailbox control is mocked | Anyone who knows an access code in the fixtures can claim that email account |
| Creating email profiles is free and unlimited | Anyone can use up the relay's funds, or create permanent profiles for strangers |
| Reviews of payees known only by email count without the payee's confirmation | Anyone who can pay a stranger could damage their profile. [ADR 0005](contracts/opidex/adrs/0005-symmetric-review-tickets.md) describes the label that is missing |
| The contract cannot be upgraded | A bug or a lost attestor key needs a new deployment, with history split across two contracts |
| Localnet addresses are unlocked in anvil | Anyone who can reach the local port can act from any test address |
