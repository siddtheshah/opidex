# ADR 0008: Email profiles and claiming

## Status

Proposed, 2026-12-30. Built for localnet, so the design can be tried before it is accepted. [ADR 0009](0009-email-proofs.md) replaces the mocked mailboxes of the first version with real proofs, and supersedes the parts marked below. It turns part of [ADR 0004](0004-linked-transaction-accounts.md), [ADR 0005](0005-symmetric-review-tickets.md) and [ADR 0006](0006-privacy-and-anonymity.md) into working code, and settles the points below where they disagree. Not for public deployment: see [Blockers](#blockers).

## Context

The project owner asked for three things:

- A profile can be associated with several email accounts and addresses.
- Anyone can create an unclaimed profile for an email account or address they do not control.
- Whoever controls it can claim that profile later.

They later added that reviews belong to profiles, not accounts. Unclaimed profiles exist so that one side can be reviewed before it joins.

The earlier drafts pull in different directions:

| Question | Drafts | Settled here |
| --- | --- | --- |
| How is an email stored? | Salted hash (0004), keyed hash (0005) | Keyed hash. A salted one cannot collect reviews before a claim |
| Registered profiles per email account | Several (0004), one (0005) | One at a time |
| What is a profile? | One per email account or address (0005), but owners have several | One per email account. A registered profile can claim any number of them |
| What does a review belong to? | The email account or address (0005) | The profile. The email account only determines which profile that is |
| Is the link public? | Recorded by the contract (0004), hidden (0006) | Hidden, unless the owner publishes it |
| Who creates unclaimed profiles? | The first opened review (0005) | The first review, or anyone directly |

ADR 0004's tag rule needed the contract to know whether two profiles share an email account, which its salted hashes hid. With one registered profile per email account, that question no longer comes up.

This version covers email accounts only.

## Terms

- **Profile**: an Opidex record on-chain. A **registered profile** has a handle and belongs to the address that created it. An **email profile** belongs to an email account, and stays unclaimed until a registered profile claims it.
- **Account**: an email account, and nothing else. **Email** is its name, such as `alex@example.com`.
- **Address**: an on-chain address, and nothing else.

## Decision

### Profile IDs

- An email is put in lowercase and loses its `+tag`. Its ID is HMAC-SHA256 of the result, under a secret key held by the attestor.
- Only the ID goes on-chain. The app shows no name or email for a profile, because a creator could otherwise attach any text to a stranger.
- Anyone who knows an email can ask the attestor for its ID and find the profile.

### Reviews belong to profiles

- A payment can name its payee by email. A review of that payment goes to the email account's profile, and creates an unclaimed one if there is none. The payee does not have to join or agree.
- Claiming a profile takes over its reviews. Nobody can claim the profile without them.
- Releasing, replacing or losing a claim leaves the reviews on the profile. The same email always leads to the same profile, so its owner cannot start again with a clean one.
- When an owner publishes several profiles, the app shows their combined complaint count.

### Creating

Anyone can ask for a profile for any valid email. The attestor signs the ID, so nobody can fill the contract with invented ones. The profile starts **Unclaimed**. It is permanent.

### Claiming

1. The app makes a **commitment**: a hash of the email ID, the claimant's address, a salt and a release key.
2. The user proves control of the mailbox with a signed email that names the commitment and the claim number, as [ADR 0009](0009-email-proofs.md) describes. The attestor never sees the address or the message. (In the first version the attestor checked the mailbox and signed the claim.)
3. The contract stores the commitment. It shows that the email is claimed, but not by whom.

- **Several email accounts**: a registered profile repeats this for each one. Outsiders cannot tell that two claims share an owner.
- **Nothing to back up**: the salt and release key come from a wallet signature, so the same wallet finds its links on any device. Each claim has new ones.
- **The mailbox decides**: a newer proof replaces the current claim. This covers lost wallets, and lets the mailbox owner end a link, as ADR 0004 requires.
- **Expiry**: a claim lasts 365 days, then the profile is unclaimed until someone proves control again. The length is a placeholder, because ADR 0004 leaves it open.
- **Release**: the owner can end their claim at any time. This needs the release key, which nobody else learns, even from a published link. It does not reveal their address.

### Going public

An owner can show their handle on an email profile, for example to run an official business profile. This uses a transaction from the owner's address and is permanent in the chain's history. Email profiles that one owner has published are shown as belonging together. Renewing creates a new hidden claim, so the owner has to publish it again.

### Relay

The attestor's relay sends creations, claims and releases, so no user's address appears in them. The contract accepts them from any sender, so another relay can be used.

### Proof of control

Superseded by [ADR 0009](0009-email-proofs.md). The first version used mocked mailboxes with an access code. There is now one kind of proof, a signed email checked by the contract, so claims no longer record a kind.

### Addresses, later

The profile ID of an address can be the chain and the address itself, which are already public. The address signs the commitment, so no attestor is needed. Claims and hidden links work the same way.

## Alternatives

- **One profile record that lists its email accounts**: simpler to read, but publishes which ones belong to one person. Merging two existing profiles would also need rules for their reviews.
- **A public link for every claim**: simpler, but ADR 0006 rules it out for people.
- **Let the creator name the profile**: easier to recognize, but invites impersonation and publishes private names.
- **Refuse a claim while another is active**: a lost wallet would lock the email account until expiry.
- **A code emailed by Opidex as the final design**: ADR 0004 rejects it, because everyone must trust the server that checks it.

## Threats and limits

- **Attestor**: one service holds the hash key, sees every email it is asked about, and could connect a false email to a profile. [ADR 0009](0009-email-proofs.md) explains what the proof does and does not prevent. It cannot remove a profile or its reviews. ADR 0005 replaces it with several operators that never see the email.
- **Hash key**: if it leaks, anyone can test guessed emails. If it is lost, no email profile can be found again.
- **Mailbox takeover**: whoever breaks into a mailbox can take its claim. The real owner can take it back the same way.
- **Unwanted profiles**: a person cannot prevent or delete a profile for their email account. Without reviews, it shows only that someone looked them up.
- **Unconfirmed payees**: ADR 0005 labels a review whose payee did not confirm the payment, and leaves it out of totals. That is not built, so these reviews count like any other.
- **Mailbox changes hands**: the next owner of an email account claims its profile with the old reviews.
- **Spam**: each creation costs the relay gas. There is no rate limit yet.
- **Timing**: someone who registers and claims within the same minute can be guessed. The attestor can also compare network connections.
- **Blockchain gateway**: the app reads the handle behind an address and the email profile through the same gateway, whose operator can connect the two. Users need a gateway they trust, or their own.
- **Wallet signature**: a site that tricks a user into signing the link message can find and release their claims. It cannot make new ones.
- **Wallet support**: recovery needs a wallet that gives the same signature each time. Some smart contract wallets do not.
- **Providers without tags**: where `a+b@example.com` is a different person, both share one profile.
- **Finding your own links** reads every email profile, which will need an index when there are many.

## Blockers

1. **Real mail providers**: the blockers in [ADR 0009](0009-email-proofs.md).
2. **Shared hash key**: blocker 4 in ADR 0005.
3. **Legal review**: blocker 5 in ADR 0005 also covers profiles that strangers create, and one-sided reviews of people known only by email.
4. **Using a hidden link**: a ticket must work without showing its owner, as in ADR 0006. A commitment only lets the owner reveal it.

## Consequences

- Localnet has mocked payments to an email. A real payment source must prove the payee's email before its reviews can count.
- The contract has to be deployed again. On localnet this happens on every start.
- The attestor now also holds the hash key and pays for relayed transactions.
