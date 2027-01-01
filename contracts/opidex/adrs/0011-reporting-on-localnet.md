# ADR 0011: Encrypted transaction reports on localnet

## Status

Proposed, 2027-01-01. Built for localnet with mocked payments. It builds step 1 of [ADR 0007](0007-transaction-reports.md) in the portable form that [ADR 0009](0009-chains-and-continuity.md) requires. Not for public deployment: see [Blockers](#blockers).

## Context

The project owner set the order of work: profiles, then transaction reports, then reviews, then search. Profiles work, so reporting comes next.

ADR 0007 describes reports but leaves open how one is stored and encrypted, and how a second report of the same payment is recognized. Its blockers concern real payment evidence, which mocked payments do not need.

| Question | Settled here |
| --- | --- |
| Who proves that the payment happened? | The attestor signs, as in [ADR 0002](0002-payment-attestations.md), until receipts can be checked in a proof |
| How do two reports count once? | The same payment always gives the same report, byte for byte |
| What is stored? | The contract keeps the report's ID and deadline week. The encrypted details are in an event |
| Can it be replayed on another chain? | Yes. The signature names no chain or contract, does not expire, and is in the event |

## Decision

### Reporting

1. Either side gives the attestor the transaction ID and its own email or merchant ID.
2. The attestor checks that the payment is completed and that this side took part. An outsider gets the same answer as for an unknown transaction ID.
3. It encrypts the details, signs the report and sends it through the relay.
4. The app finds the report on-chain and opens it with the same transaction ID and email or merchant ID.

The other side does not have to act, join or have a profile. Reporting does not create a profile either, because that would show that someone was named in a payment. If the other side reports too, nothing changes.

A payment with the same email on both sides is refused, as in [ADR 0005](0005-symmetric-review-tickets.md). Nobody can tell when one person uses two different emails to pay themselves.

### What others see

| Public | Encrypted |
| --- | --- |
| Report ID, deadline week, whether the payment is mocked | Both profile IDs, payment key, amount, currency, date and kind of proof |

- All reports have the same length.
- The deadline follows [ADR 0005](0005-symmetric-review-tickets.md): 60 days after the payment, rounded up to the end of that week. Weeks end on Thursday at 00:00 UTC, because they are counted from 1970.
- The mocked label is public because of the product invariant. Other kinds of proof stay hidden, so that they do not divide the reports into smaller groups.

### Encryption

- Each payment record has a **secret**: HMAC-SHA256 of all its details under a key held by the attestor.
- The report ID is SHA-256 of the details and the secret. It fixes the details, and nobody can test guesses against it without the secret.
- The details are encrypted with AES-256-GCM, under a key made from the secret.
- The secret is encrypted twice, once for each side. Each key comes from the payment ID, the report ID and that side's own email or merchant ID. A leaked payment ID alone opens nothing.
- There is no random part, which is what makes repeated reports identical. Every key encrypts one message only: if any detail changes, so do the report ID and all keys.

Reading a report needs no attestor. As in ADR 0007, a key only allows reading. Using a ticket will also need proof of controlling the email account.

### Portable signatures

The signature uses an EIP-712 domain with a name, a version and a salt for the environment, and no chain ID or contract address. All chains of one environment share the salt, so localnet reports are never valid in production. Existing signatures for reviews and profiles keep their old form for now.

### Measured

A report costs about 64,000 gas on localnet.

## Alternatives

- **Publish the payment key, parties and amount**: simpler, but it is the spending history that [ADR 0006](0006-privacy-and-anonymity.md) rules out. Reports are permanent, so this could not be corrected later.
- **Random encryption**: the usual choice, but each side's report would look different, and the contract could not tell that they describe one payment.
- **A public mark for each payment**: would detect a second report with different details too, but the contract would then refuse a correct report after a wrong one. ADR 0007 rules that out.
- **Store the encrypted details in the contract**: easier to read, but costs several times more for every payment.
- **Show each side a search tag**: finding a report would be faster, but it puts more on-chain. Trying each report is enough at this size.

## Threats and limits

- **Attestor**: it sees both sides of every payment it reports, and could sign false reports. It cannot remove one.
- **Report key**: if it leaks, someone who can guess every detail of a payment can confirm the guess. If it is lost, payments reported again get a second report.
- **Corrected payments**: if a payment's details change at the source, a new report is a separate one. Reviews must not count both. `findReport` returns the newest on the chain it reads.
- **Leaked payment ID**: whoever also knows or guesses one side's email or merchant ID can read the report. The mocked IDs on localnet are easy to guess. Real ones are long and random.
- **On-chain payments are not covered**: their IDs and addresses are public, so these keys would hide nothing. ADR 0007 describes the extra secret they need.
- **Timing**: the relay sends each report at once, which shows roughly when someone reported. ADR 0006 asks for weekly batches.
- **Late reports**: the contract accepts a report after its deadline, because a replay must still work. Published volume needs a rule for these, so that nobody can change an old pool.
- **Small numbers**: with few reports in a week, others can guess whose they are.
- **Finding a report** tries every report so far. An index or a date range is needed when there are many.
- **The old review path is unchanged**: posting a review still publishes the payment key, exact amount and date, and does not use the report. Its payment check also confirms the payee, amount and date to anyone who has a transaction ID and tries the public business profiles. With that business's merchant ID, they can then open the report.

## Blockers

1. The blockers in [ADR 0007](0007-transaction-reports.md#blockers): a payment ID that both sides can get, signed evidence for the seller, and keys for on-chain payments.
2. Weekly batches in the relay.
3. A way to keep or replace the attestor's keys without creating second reports.

## Consequences

- The contract constructor also takes the environment salt, so the contract has to be deployed again. On localnet this happens on every start.
- Mocked payments now name the customer's email as well as the payee.
- The next step, posting reviews, can use a report as the ticket for each side. That proof will need the report ID inside a circuit, and may need a hash that is cheaper there than SHA-256.
