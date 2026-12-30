# ADR 0008: Email profiles and claiming

## Status

Proposed, 2026-12-30. Built for localnet with mocked mailboxes, so the design can be tried before it is accepted. It turns part of [ADR 0004](0004-linked-transaction-accounts.md), [ADR 0005](0005-symmetric-review-tickets.md) and [ADR 0006](0006-privacy-and-anonymity.md) into working code, and settles the points below where they disagree. Not for public deployment: see [Blockers](#blockers).

## Context

The project owner asked for three things:

- A profile can be associated with several emails and wallets.
- Anyone can create an unclaimed profile for an address they do not control.
- Whoever controls the address can claim that profile later.

The earlier drafts pull in different directions:

| Question | Drafts | Settled here |
| --- | --- | --- |
| How is an address stored? | Salted hash (0004), keyed hash (0005) | Keyed hash. A salted one cannot collect reviews before a claim |
| Accounts per address | Several (0004), one (0005) | One at a time |
| What is a profile? | One per address (0005), but owners have several addresses | One record per address. An account holds any number of them |
| Is the link public? | Recorded by the contract (0004), hidden (0006) | Hidden, unless the owner publishes it |
| Who creates unclaimed profiles? | The first opened review (0005) | Anyone. A first review can still do it later |

ADR 0004's tag rule needed the contract to know whether two accounts share an address, which its salted hashes hid. With one account per address, that question no longer comes up.

This version covers email only.

## Decision

### Profile IDs

- An address is put in lowercase and loses its `+tag`. Its ID is HMAC-SHA256 of the result, under a secret key held by the attestor.
- Only the ID goes on-chain. The app shows no name or address for a profile, because a creator could otherwise attach any text to a stranger.
- Anyone who knows an address can ask the attestor for its ID and find the profile.

### Creating

Anyone can ask for a profile for any valid address. The attestor signs the ID, so nobody can fill the contract with invented ones. The profile starts **Unclaimed**. It is permanent.

### Claiming

1. The app makes a **commitment**: a hash of the email ID, the account and a salt.
2. The user proves control of the mailbox. The attestor signs the ID, the commitment and the claim number. It never sees the account.
3. The contract stores the commitment. It shows that the email is claimed, but not by whom.

- **Several emails**: an account repeats this for each address. Outsiders cannot tell that two claims share an owner.
- **Nothing to back up**: the salt comes from a wallet signature, so the same wallet finds its links on any device. Each claim has a new salt.
- **The mailbox decides**: a newer proof replaces the current claim. This covers lost wallets, and lets the mailbox owner end a link, as ADR 0004 requires.
- **Expiry**: a claim lasts 365 days, then the profile is unclaimed until someone proves control again. The length is a placeholder, because ADR 0004 leaves it open.
- **Release**: the account can end its claim at any time. This does not reveal the account.
- **Reviews stay** through claiming, release, replacement and expiry.

### Going public

An owner can show their handle on an email profile, for example to run an official business profile. This uses the account's own transaction and is permanent in the chain's history. All profiles published by one account are shown as one owner. Renewing creates a new hidden claim, so the owner has to publish it again.

### Relay

The attestor's relay sends creations, claims and releases, so no user account appears in them. The contract accepts them from any sender, so another relay can be used.

### Proof of control

Claims record how control was proven, like payments do. Localnet uses mocked mailboxes with an access code, and the app labels those claims as mocked. A real proof is the signed message in ADR 0004. It must name the commitment, so nobody can reuse it, and come from the untagged address.

### Wallets, later

A wallet's ID can be its chain and address, which are already public. The wallet signs the commitment itself, so no attestor is needed. Accounts, claims and hidden links work the same way.

## Alternatives

- **One profile record that lists its addresses**: simpler to read, but publishes which addresses belong to one person. Merging two existing profiles would also need rules for their reviews.
- **A public link for every claim**: simpler, but ADR 0006 rules it out for people.
- **Let the creator name the profile**: easier to recognize, but invites impersonation and publishes private names.
- **Refuse a claim while another is active**: a lost wallet would lock the address until expiry.
- **A code emailed by Opidex as the final design**: ADR 0004 rejects it, because everyone must trust the server that checks it.

## Threats and limits

- **Attestor**: one service holds the hash key, sees every address it is asked about, and could sign a false claim. It cannot remove a profile or its reviews. ADR 0005 replaces it with several operators that never see the address.
- **Hash key**: if it leaks, anyone can test guessed addresses. If it is lost, no email profile can be found again.
- **Mailbox takeover**: whoever breaks into a mailbox can take its claim. The real owner can take it back the same way.
- **Unwanted profiles**: a person cannot prevent or delete a profile for their address. It shows only that someone looked them up.
- **Spam**: each creation costs the relay gas. There is no rate limit yet.
- **Timing**: someone who registers and claims within the same minute can be guessed. The attestor can also compare network addresses.
- **Blockchain gateway**: the app reads the account's handle and the email profile through the same gateway, whose operator can connect the two. Users need a gateway they trust, or their own.
- **Wallet signature**: a site that tricks a user into signing the link message can find and release their claims. It cannot make new ones.
- **Wallet support**: recovery needs a wallet that gives the same signature each time. Some smart contract wallets do not.
- **Providers without tags**: where `a+b@example.com` is a different person, both share one profile.
- **Finding your own links** reads every email profile, which will need an index when there are many.

## Blockers

1. **Real proof of control**: signed messages, with the open questions in ADR 0004.
2. **Shared hash key**: blocker 4 in ADR 0005.
3. **Legal review**: blocker 5 in ADR 0005 also covers profiles that strangers create.
4. **Using a hidden link**: a ticket must work without showing its account, as in ADR 0006. A commitment only lets the owner reveal it.

## Consequences

- Payments do not name email addresses yet, so email profiles have no complaints until a payment source does. The contract can already store them.
- The contract has to be deployed again. On localnet this happens on every start.
- The attestor now also holds the hash key and pays for relayed transactions.
