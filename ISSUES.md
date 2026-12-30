# Opidex open findings

These are accepted for the localnet proof of concept and block any public deployment. Each has a task in [TASKLIST.md](TASKLIST.md).

| Finding | Consequence |
| --- | --- |
| Knowing a transaction ID is enough to claim it | A seller knows its own transaction IDs, so it could use up a customer's review right |
| One attestor key vouches for every payment | A stolen or misused key can create fake reviews, though it cannot remove real ones |
| The attestor has no rate limits | Anyone who can reach it can guess transaction IDs |
| The relay stores text before the contract accepts the review | One valid attestation can pay for several uploads until it expires |
| Localnet accounts are unlocked in anvil | Anyone who can reach the local port can act as any test account |
