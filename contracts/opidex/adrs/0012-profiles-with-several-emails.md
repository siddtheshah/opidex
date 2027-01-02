# ADR 0012: One profile with several emails

## Status

Proposed, 2027-01-01. Built for localnet. The project owner chose connected emails on that date. It replaces these parts of [ADR 0008](0008-email-profiles.md): hidden links, publishing them, the relay for claims and releases, and the rule that a registered profile's emails stay separate. It also changes what the claim code of [ADR 0010](0010-email-proofs.md) names. The rest of both still applies.

## Context

The project owner asked that a profile can hold one or several emails, and that a claimed profile can absorb an unclaimed one by proving control of its email account.

In ADR 0008 a registered profile could claim several emails, but each kept its own reviews. Nobody could see that they belonged together unless the owner published it. An owner could leave a badly reviewed email hidden, and search by review score would have ranked each email separately.

One profile with one set of reviews cannot hide which emails belong to it. The owner was asked to choose between the two, and chose connected emails.

## Decision

### What a claim does

- A registered profile proves control of an email account with a signed message, as in ADR 0010. The email's profile, with all its reviews, becomes part of the registered profile.
- It can do this for any number of emails.
- Looking up any of them leads to the same handle, the same reviews and the same score. Anyone who knows two of them can see that they belong together.
- The chain shows the owner's address and a keyed hash of each email, never the email.

### Who sends it

The owner's own address sends the claim, and the claim code names that address. Without the owner's agreement, someone could add their own badly reviewed email to another person's profile. The relay and the attestor no longer take part in claiming, apart from the binding of ADR 0010. Opening an unclaimed profile still goes through the relay.

### Where reviews count

Reviews stay stored under the email they were written about. The contract keeps a list of every email that a profile holds or has held, and how many of its reviews count.

| Event | Reviews |
| --- | --- |
| A profile claims an email | All reviews of the email count for it, old and new |
| It releases the email | Reviews so far still count for it. Later ones do not |
| Another profile proves control | The same, and all reviews also count for the new owner |
| The claim expires after 365 days | The same as a release. If the owner proves control again, all reviews count |

So nobody can clear past reviews by moving emails around, and a new owner cannot take an email without its history. Two claimed profiles cannot be merged in one step. Their emails move one at a time, each with a proof.

A review that counts for two profiles is still one review. Totals over several profiles must count each payment once.

### Reports

A [transaction report](0011-reporting-on-localnet.md) names profile IDs of emails, and these never change. Whoever can read a report looks up who holds those emails now.

### What a real Gmail message showed

Tested on 2027-01-01 with `npm run localnet:email-test`. The contract accepted a claim made with a real message. This answers blocker 1 of ADR 0010 for Gmail only.

- Gmail signs with RSA-2048 and relaxed headers. The signed headers of a short message are 667 bytes, and the limit is 1,024.
- Gmail does not sign a message in the sender's own inbox. A claimant has to send it to another mailbox and use the copy from there, or the copy in the failure notice of an address that cannot receive mail.
- Gmail had replaced its signing key. A fixed list of keys soon refuses honest claims, so the registry of [ADR 0004](0004-linked-transaction-accounts.md#signing-keys) is needed before launch.

## Alternatives

- **Hidden until published**: keeps ADR 0008's privacy, but an owner could show only the good emails.
- **Copy the reviews into the owner's profile**: simpler to read, but the cost grows with the number of reviews, so a long list could make an email impossible to claim.
- **Let all reviews leave with the email**: simpler, but releasing one email would clear the profile's record.
- **Let a relay send the claim with the owner's signature**: lets someone else pay the gas, and is needed to replay claims on a mirror. It can be added without changing what is stored.

## Threats and limits

- **Privacy**: a claim connects an address, a handle and an email for everyone who knows the email, and stays in the chain's history after a release. It also connects them to the reviews that the same profile has written. [ADR 0006](0006-privacy-and-anonymity.md) wanted this hidden for people. A person who wants to keep two emails apart needs two registered profiles.
- **Leaving early**: an owner who expects a complaint can release the email before it is posted. It then counts only for the email, where anyone who looks it up still finds it. A public history of released emails or a waiting period could prevent this.
- **Mailbox takeover**: reviews of a stolen email also count for the thief's profile. The real owner takes the email back with a new proof. Reviews written in between then count for them too.
- **Mailbox changes hands**: the next owner of an email account takes over its old reviews, as in ADR 0008. The previous profile keeps them as well.
- **Paying yourself**: the attestor refuses a report only when both sides have the same email. One profile can now hold both, which anyone can see once it has claimed them. Volume and scores must leave such payments out.
- **Gas**: the owner now pays about 4 million gas for each claim. Sponsored gas needs the relay described above.
- **Portable claims**: [ADR 0009](0009-chains-and-continuity.md) needs claims that anyone can send on any chain. Blocker 4 of ADR 0010 remains, and now also covers the sender and releases.

## Consequences

- The contract has to be deployed again. On localnet this happens on every start.
- The client needs no wallet signature to find an owner's emails.
- The review score of step 4 in the [task list](../../../TASKLIST.md) can be worked out for a registered profile.
