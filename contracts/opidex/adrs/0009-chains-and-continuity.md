# ADR 0009: Base first, mirrored chains and continuity

## Status

Draft, proposed 2027-01-01. The project owner has decided the points under [Owner decisions](#owner-decisions). How to meet them is proposed here. It settles the network left open in [ADR 0001](0001-ethereum-and-arweave.md) and, if accepted, changes the 15-minute approval in [ADR 0002](0002-payment-attestations.md). See [Blockers](#blockers).

## Context

Opidex promises that no pressure on the host can remove a review. One L2 weakens that promise. Base has a single sequencer, which can refuse transactions, and its upgrade keys could in principle change what the chain holds. Arbitrum has the same kinds of risk, but under different operators.

Ethereum mainnet avoids most of this, but storage costs more there, and is due to rise about fivefold per new slot with the Glamsterdam upgrade.

Today's contract cannot be copied to another chain:

- Attestor signatures name one chain and one contract, and expire after 15 minutes.
- Only the reviewer's own address can submit a review, register a handle or publish an email link.
- Each contract knows only its own used payments, so one payment could be reviewed once per chain.

## Owner decisions

1. **Base is the primary chain.**
2. **Opidex stays compatible with Arbitrum One.**
3. **Full launch needs at least one live L2 mirror.** Arbitrum One is the planned one.
4. **There is a continuity plan** for censorship of the site, tested before full launch.
5. **Each review is written once to Arweave.** Any chain where its transaction is replayed refers to that same copy.

## Terms

- **Record**: a signed Opidex action, such as a review, that is valid on every listed chain.
- **Replay**: submitting an existing record to another chain. Nobody signs again.
- **Primary**: the chain where new records go first. It also settles conflicts.
- **Mirror**: a chain that receives every record by replay.
- **Manifest**: the public list of chains and contract addresses, naming the primary.

## Decision

### One contract for every chain

- The same source and compiler settings are deployed on each chain, using only standard EVM features. No contract depends on a bridge or on messages from another chain.
- No feature may require a service that exists on only one chain. A paymaster limited to Base can be a convenience, but never the only way to post.
- CI runs the contract tests against both chains' rules, and every release is deployed to both testnets.

### Records

- **Signatures cover the action, not the chain.** The EIP-712 domain leaves out the chain ID and contract address. It has a fixed salt for each environment, so testnet and mocked records are never valid in production.
- **Anyone can submit a record.** The contract checks signatures and ignores who sent the transaction. Nobody gains by copying a record, because it can only have the same result.
- **Approvals do not expire.** A review must still be replayable years later. Dates come from the signed record. The contract stores its own block time separately.
- **A review does not need a registered handle.** Otherwise someone could block its replay by taking the handle first on a mirror.
- **Signatures travel with the event**, so the full record can be read from any chain that has it.

### Written once to Arweave

Each review is one Arweave upload. It names no chain or contract. Every chain stores the same Arweave ID and SHA-256 hash.

A review is published in this order:

1. The attestor checks the payment. The relay prepares and signs the Arweave upload without sending it, which fixes its ID.
2. The reviewer's app checks the prepared upload, then signs the record: payment, profile, Arweave ID, hash and date.
3. The attestor saves the record as the only one it will ever approve for that payment, and signs the same record.
4. The relay uploads the text, and the app checks that it can be read back. Both keep the prepared upload until then, so a failed one can be sent again with the same ID.
5. Anyone submits the record to the primary, then to each mirror.

The signatures cannot be inside the review's own file, because they cover its ID. They are kept in events, in the reviewer's own copy, and in a public **record archive**: regular batches of records, also stored on Arweave. The archive holds only what is already on-chain, and never repeats the review text.

### One review per payment across chains

- Each contract still accepts a payment once.
- The attestor approves one record per payment, ever. Asking again returns the same record. The reviewer cannot change the text after approval.
- Readers combine all listed chains and count each payment once. A review found on any listed chain counts.
- Two different approved records for one payment prove that the attestor broke its rule. Readers show the one on the primary and flag the conflict.

If accepted, the product invariant "one payment allows one review, enforced by the contract" becomes "enforced by the contract on each chain, and by a single approval across chains".

### Profiles, handles and email claims

- **Business and email profiles** are opened by attestor signatures, which become records. They are replayed before the reviews that need them.
- **Handles** are unique only on the primary. A profile's address is its identity everywhere, and mirrors cannot award a handle.
- **Email claims, renewals and releases** change over time, so their order matters. They keep their claim numbers, and a claim's 365 days count from its signed date. A mirror that is behind must not present an old claim as current.

### Choosing and running mirrors

- A mirror must have a different sequencer operator and different upgrade keys from the primary.
- Every record should reach each mirror within 24 hours. Delays are shown publicly.
- The mirroring tool is open source and needs no key except one that pays gas. Anyone can run it, or rebuild a new chain from the record archive.

### Rules for later designs

[ADR 0004](0004-linked-transaction-accounts.md) to [ADR 0007](0007-transaction-reports.md) replace visible payments and the attestor with proofs. Those designs must keep records portable:

- Proofs must not name a chain. They must commit to the Arweave ID and hash.
- The mark that stops a ticket being used twice must be the same on every chain.
- With no attestor to approve only one record, conflicts are settled by what the primary accepted first. The designs must say what happens if the primary is gone.
- Sealed entries have a deadline. A replay after it must still be accepted, but a late entry must not. That needs public proof of when a record existed, such as a regular fingerprint of all records on Ethereum.
- Key registries and report sets must match on every chain before proofs that depend on them are replayed.
- Replays go through a relay in batches, so that mirroring reveals nothing that ADR 0006 hides.

## Launch stages

| Stage | Chains | Requirement |
| --- | --- | --- |
| Testnet | Base Sepolia and Arbitrum Sepolia | Records replay in both directions |
| Limited launch | Base | Portable records and the record archive work from the first review |
| Full launch | Base, plus at least one live L2 mirror | All checks below pass |

Portable records cannot wait, because nobody can edit a review later to add a portable signature.

Before **full launch**:

- [ ] The mirror holds every record from the primary, and has stayed within 24 hours for 30 days.
- [ ] Someone without host access has rebuilt Opidex on a new chain from public data alone.
- [ ] The app reads and posts with the primary unavailable.
- [ ] A record has been submitted through Ethereum, without the sequencer, on both chains.
- [ ] Independent signers manage the email signing keys, as in phase 2 of [ADR 0004](0004-linked-transaction-accounts.md#signing-keys), if receipts are in use by then.
- [ ] The continuity plan has been rehearsed from start to finish.

## Continuity plan

The aim is that existing reviews stay readable whatever happens to the host, and that posting continues where possible. No step needs the host's permission.

| Target | What still works | Response |
| --- | --- | --- |
| **Website or domain** | Contracts, Arweave, all reviews | Use the static build from Arweave or any other host. Publish alternative addresses in advance |
| **Arweave gateway** | The stored text | Switch gateway. Anyone can serve a copy, because the hash proves it is right |
| **Base sequencer refuses records** | Reading, and the mirror | Submit through Ethereum. If that fails, post to the mirror first |
| **Base halts or is changed** | The mirror and the archive | Read from the mirror, make it the primary, and replay to a new second chain |
| **Relay** | Everything except sponsored posting | Anyone can submit a record and pay its gas |
| **Attestor shut down or pressured** | All existing and approved reviews | New approvals stop until a replacement is in place. See [Blockers](#blockers) |
| **Host's repository or team** | Code and data copies held by others | Others run Opidex from the public source, archive and manifest |

**Prepared in advance**

- The manifest and static build are on Arweave and with at least two unrelated hosts. The app includes the last manifest, and lets users choose their own chain connections and gateways.
- A full download of reviews and records is published regularly.
- Each reviewer can save their own signed record, and submit it without Opidex.

**Changing the primary**

1. **Trigger**: the primary has accepted no valid records for 24 hours, including through Ethereum, or its records no longer match the archive.
2. New records go to the mirror first. Readers already combine all chains, so nothing disappears while this happens.
3. A new manifest names the new primary, with the reason and the evidence. Its handles start from the old primary's last undisputed state.
4. Missing records are replayed, and a new mirror is started.

Whoever signs the manifest can suggest a chain, but cannot alter a record. Readers can reject a manifest and choose their own.

**Rehearsal**: run the plan before full launch and every six months, and publish the results.

**Legal limits**: this plan protects the public record. It does not decide what the host's own website may show. That follows the narrow, logged hiding policy in ADR 0001, and needs the legal review in [TASKLIST.md](../../../TASKLIST.md).

## Alternatives

- **Base only**: cheapest and simplest, but one operator could block new reviews.
- **Ethereum mainnet only**: the strongest single chain, but costs depend on busy periods and rising storage prices. It can be added later as another mirror.
- **Solana**: has no single operator, but needs a rewrite and a permanent storage deposit.
- **Split reviews between chains**: every chain would hold reviews that exist nowhere else.
- **Connect the contracts with a bridge**: would enforce one review per payment across chains, but whoever controls the bridge could forge or block records.
- **A standby mirror, filled only when needed**: saves most of the mirroring cost, but would first be tested in an emergency. It is enough for the limited launch.
- **Signatures inside the review file**: one file would hold everything, but signatures could not cover its ID. Anyone replaying the review could then attach a wrong Arweave ID, permanently.
- **A separate Arweave upload for each chain**: pays repeatedly for the same text, and gives one review several IDs.

## Threats and limits

- **Attestor**: still a single point of failure for new reviews, and approvals that never expire make a stolen key more harmful. A thief could approve false reviews on every chain.
- **Lost approval list**: if the attestor forgets what it approved, it could approve a payment twice. The list must be saved before signing, backed up, and checked against the chains.
- **Claiming by transaction ID**: a stolen claim now locks the payment when it is approved, not when it is posted. The existing finding in [ISSUES.md](../../../ISSUES.md) becomes more serious.
- **Shared dependencies**: both L2s rely on Ethereum, and both could receive the same legal order.
- **Mirror delay**: records newer than the last replay exist only on the primary and in their reviewers' copies.
- **Different answers**: two chains can briefly disagree, mostly about email claims. The app must show which chain it used.
- **False manifests**: an attacker could publish a list with a fake contract. Readers must check record signatures, not only the list.
- **Wallet types**: a smart contract wallet's signature may be valid only on chains where that wallet exists. At first, records accept only signatures from ordinary address keys, including embedded wallets. This limits the passkey sign-up in TASKLIST.md.
- **Permanence**: more copies make a harmful or private review harder to contain.

## Blockers

1. **Attestor continuity**: decide how a lost, stolen or blocked attestor is replaced without letting the host control reviews. Old records must stay valid, and a stolen key must stop working.
2. **Prepared uploads**: confirm with a real bundling service that an upload's ID can be fixed before it is sent, and that the text is later found by that ID.
3. **Submitting through Ethereum**: confirm how this works on Base now that it runs its own software, and how long it takes on both chains.
4. **Later designs**: ADRs 0004 to 0007 must meet the rules above before they are accepted.

## Open questions

- Who signs the manifest, and how many signers does it need?
- How often is the record archive written, and who pays for it and for mirroring?
- Should Ethereum mainnet hold a regular fingerprint of all records from the start, or only once sealed entries need it?
- Does a passkey signature that works on every chain justify the extra contract code?

## Consequences

- The contract, attestor, client and review flow all change, and the contract is deployed again. This must happen before the first real review.
- At prices from late December 2026, a review costs an estimated 0.2 cents on Base alone and 0.8 cents with an Arbitrum mirror. This assumes bundled Arweave uploads, and must be measured on testnets.
- The app reads from several chains and removes duplicates. The planned indexer must do the same.
- The attestor becomes stateful, and its approval list needs backups.
- Contract fixes have to be deployed on every chain.
- No single L2 operator can remove a review from Opidex or stop it being posted elsewhere. Until the attestor is replaced, it can still refuse to approve new ones.
