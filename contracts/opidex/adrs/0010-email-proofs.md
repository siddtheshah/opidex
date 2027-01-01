# ADR 0010: Proving control of an email account

## Status

Proposed, 2026-12-31. Built for localnet. It replaces the mocked mailboxes in [ADR 0008](0008-email-profiles.md) and builds the linking message of [ADR 0004](0004-linked-transaction-accounts.md). Not for public deployment: see [Blockers](#blockers).

## Context

Whoever controls an email account can claim its profile. Until now an access code stood in for that control, and the contract trusted the attestor's word.

The project owner asked to try [ZK Email](https://zk.email), and to make it work on localnet first. Mail providers sign outgoing messages with DKIM. A zero-knowledge proof can show that such a signature exists without showing the message.

## Decision

### The message

The claimant sends an email from the account they are claiming. Its subject is exactly `Opidex claim ` and a **claim code** of 62 hex digits. It can go to any mailbox.

- The contract computes the code from the chain, its own address, the profile ID, the commitment, the claim number and a recent block hash.
- The code names the hidden commitment, so nobody else can use the message for their own claim.
- The claim number makes each message work once.
- The block hash makes a message useful for 256 blocks only. Someone with brief access to a mailbox cannot collect messages for later.
- Replies and most automatic answers change the subject, so they do not make a claim.

### The proof

The browser makes the proof, so the message never leaves the device. The proof shows that:

1. a registered key signed the message headers, with RSA-2048 and SHA-256;
2. the key belongs to the domain of the sender;
3. the only sender is the blinded email, without a tag;
4. the subject holds the claim code.

It has three public values: the root of the key registry, the blinded email and the claim code. It reveals nothing else, including which provider signed.

### From the email to the profile

A profile ID needs the attestor's secret key, which a proof made in the browser cannot use. So the attestor signs a **binding**: this profile ID and this **blinded email** belong to the same email account. A blinded email is a hash of the email and 32 random bytes. The contract checks the binding and the proof, which share the blinded email.

The attestor no longer decides who controls a mailbox, and it does not see the message or the claimant.

### Signing keys

The registry is a Merkle tree with a leaf for each pair of sender domain and key. The contract stores its root, fixed at deployment. On localnet the keys belong to a local mail server that stands in for the providers.

### Tools

- The circuit is written in Noir 1.1 and proven with Barretenberg 5.3 (UltraHonk). No setup of our own is needed. Proofs use the public points of the Aztec Ignition ceremony, pinned by hash.
- It follows ZK Email's method but not its code. The `zkemail.nr` library does not compile with a current Noir version, so signature checking and header parsing are written here on the Noir team's libraries.
- noir-bignum 0.9.2 needs a change to one line before Noir 1.x can read it. The line is in a function that this circuit does not use. The build makes this change and pins the library by commit.
- The compiled circuit and the Solidity verifier are committed. `npm run circuit:build` creates both.

### Measured

| | |
| --- | --- |
| Circuit size | 196,721 gates |
| Claim in desktop Chromium, four threads | about 14 seconds |
| Proof alone in Node.js, four threads | about 8 seconds |
| Proof size | 9.5 KB |
| Checking a proof on-chain | about 4 million gas |

## Alternatives

- **A code emailed by Opidex**: ADR 0004 rejects it, because everyone must trust the server that checks it.
- **Let the attestor check the DKIM signature**: much simpler, but it would read the message and could invent claims.
- **ZK Email's hosted prover**: faster on slow devices, but a server would see the message.
- **Publish the sender's domain**: this would make the registry simpler, but a custom domain can identify a person.
- **Put the profile ID in the circuit**: needs the shared hash key of [ADR 0005](0005-symmetric-review-tickets.md), which does not exist yet.

## Threats and limits

- **Attestor**: it could bind someone's profile ID to an email account of its own and claim that profile. The real owner can claim it back. Removing this needs ADR 0005's shared key.
- **Mail provider**: it can sign a message for any of its accounts, and so claim their profiles. This also applies to whoever steals its key.
- **Trusting the From field**: some providers let one customer send as another. A key may be registered only for domains whose provider prevents that, allows one From field and signs with relaxed headers. The circuit refuses several senders, but cannot see a second From field that is written differently, which relaxed headers rule out.
- **Tricking the owner**: someone can ask an owner to send a message with their code. The subject says that it is a claim, and the owner can take the profile back.
- **Services that repeat a subject**: a mailing list, contact form or auto-reply that sends a stranger's subject unchanged from its own email account can be made to claim that account's profile. The owner can take it back.
- **Tagged messages**: a message from `alex+shop@example.com` cannot claim `alex@example.com`, because some providers give tagged emails to other people.
- **Key changes**: the registry cannot change after deployment yet. A provider that replaces its key would lock out its accounts.
- **One chain only**: a claim code names one chain and one contract and stops working after 256 blocks. [ADR 0009](0009-chains-and-continuity.md) needs claims that can be replayed on a mirror, without a chain name or an expiry.
- **Message format**: only RSA-2048 with relaxed headers is supported, with signed headers of at most 1,024 bytes. Senders with letters outside ASCII in the email itself are not supported.
- **Circuit mistakes**: an error in the circuit could allow false claims. It has tests for altered and misplaced input, but no audit.
- **Slow devices**: phones are not measured. Without cross-origin isolation the browser uses one thread and is several times slower.

## Blockers

1. **Real providers**: test messages from the main providers, including whether they sign what users send to themselves.
2. **Key registry changes**: the rules are in [ADR 0004](0004-linked-transaction-accounts.md#signing-keys), but this contract has a fixed list.
3. **Audit** of the circuit and of the patched library.
4. **Portable claims**: replace the chain, contract and block hash in the claim code, so that ADR 0009 can replay claims. Another way is then needed to stop someone with brief access to a mailbox from collecting messages for later.
5. **Cost**: measure what 4 million gas costs on Base and on its mirror.

## Consequences

- The contract constructor also takes the verifier and the registry root, and the verifier uses two linked libraries.
- Claims no longer record a kind of proof, and the attestor has a `bind` endpoint.
- Localnet has a mail server, and the web app must be served with cross-origin isolation headers.
- The first run downloads about 8 MB of public points.
- ADR 0004 can reuse the circuit's parts for Stripe receipts.
