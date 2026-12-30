# ADR 0005: Review tickets for both sides, and unclaimed profiles

## Status

Draft, proposed 2026-12-30. Not ready to accept: see [Blockers](#blockers). It builds on the email links in [ADR 0004](0004-linked-transaction-accounts.md), which is also a draft, and changes two of its rules.

## Context

Today only the customer can review, and only a business can have a profile. But both sides of a payment can behave badly, and both can be identified the same way:

- [ADR 0004](0004-linked-transaction-accounts.md) links an Opidex account and an email address in both directions.
- A payment proof can name each side by email address, or by wallet address for an on-chain payment.

Together these connect a payment to an Opidex account on each side. The other side may not have joined Opidex yet, and that must not protect it from a review.

## Decision

### Who privacy protects against

| Observer | Before the deadline | After the deadline |
| --- | --- | --- |
| The other party | Must not learn whether a review was posted | May recognize the author. Preventing this is **not a goal** |
| Everyone else | Must not learn whether a review was posted | Must not learn the author's email address or the payment details |

The other party knows the payment, so it can usually work out who wrote the review. Hiding the posting until the deadline keeps the choice blind. It is not meant to keep the author anonymous to the other party.

### One ticket per side

A **ticket** is the right to review one payment. Each proven payment creates two:

| Ticket | Used by | Reviews |
| --- | --- | --- |
| Payer's | Account linked to the payer's address | Payee |
| Payee's | Account linked to the payee's address | Payer |

- The contract marks tickets as used by payment key and side, so neither side can use up the other's.
- Both tickets follow the same rules: one permanent, negative review, with the same deadline.
- A payment with the same party on both sides creates no tickets.
- Reviewed volume is counted separately for reviews received as payer and as payee.

If accepted, this changes the product invariant "one payment allows one review" to "one payment allows one review **from each side**".

### Reviews are sealed until the deadline

Each side decides whether to post without seeing the other's review, or gives up its chance. Both sides have the same deadline: 60 days after the payment, rounded up to the end of that week so that many payments share it.

Every review is negative, so knowing that one was posted is almost as good as reading it. Posting is therefore split into two steps that nobody can connect before the deadline:

| Step | When | What others see |
| --- | --- | --- |
| **Placeholder** | Routinely, for every payment the app can prove | Someone may review some payment due that week |
| **Sealed entry** | Only if the user goes ahead, any time before the deadline | One of that week's placeholders was used, but not which |

1. **Placeholder.** The app proves the ticket and records a hidden reference to a review that may never be written. It does this whether or not the user is unhappy. It does not show the payment or the parties.
2. **Sealed entry.** To post, the user proves that they hold one of the week's unused placeholders without showing which. The contract accepts one entry per placeholder. The entry cannot be changed or withdrawn, and is sent through a relay so that the sending address does not identify the author.
3. **Opening.** At the deadline, all of the week's entries open together. Each one then shows what is listed under [What an opened review shows](#what-an-opened-review-shows). Unused placeholders expire without revealing their payment.

- **Opening does not depend on the author.** Entries are encrypted to the deadline with a public timelock network such as drand, which releases the key at that time. Anyone can then open them, so an author cannot read the other review first and keep their own closed.
- **Blank entries hide the number of reviews.** For a placeholder the user leaves unused, the app sends a blank entry at a random time before the deadline. It looks the same as a review until it opens, and then shows only that it was blank.
- **Unreadable entries are ignored** and use up their placeholder.
- **There is no early opening**, even when both sides have posted, because that would reveal that both had.

### What an opened review shows

- **Public**: the text, the reviewed profile, the author's handle, the currency, the rounded amount, the week of the payment, the kind of proof, and whether the reviewed party is confirmed.
- **Never public**: email addresses, the payment ID or a hash that others could match to it, the exact amount and date, and any statement that two reviews share a payment.

The proof shows that the rounded amount and week are correct. Reviewed volume adds up the rounded amounts, because exact totals would reveal each exact amount.

### Profiles belong to addresses

A review attaches to the reviewed party's email or wallet address, not to an Opidex account. Each address has one profile ID:

- **Wallet**: the chain and the address, which are already public.
- **Email**: a keyed hash of the normalized address. Normalizing puts it in lowercase and removes any `+tag`, so tags cannot create extra profiles.

The same email address must always give the same ID, or its reviews could not be collected before it is claimed. This replaces the salted hash in ADR 0004. The hash needs a secret key because anyone could test guessed addresses against a plain one. Several independent operators hold shares of the key. They compute an ID without seeing the address, and return a proof that the contract can check.

### Unclaimed profiles

1. The first review of an address to be opened creates its profile automatically. The reviewed party does not need an account, and its consent is not required.
2. The profile is marked **Unclaimed**. It never shows the email address. It shows a name only if the payment proof contains a business name, and never shows a private person's name.
3. The owner claims it by linking the address to an Opidex account, as in ADR 0004. For a wallet, both the wallet and the account sign.
4. Claiming connects existing and future reviews to the account. It also lets the owner use their own tickets.

Claiming removes nothing. If a link ends or expires, the profile becomes unclaimed again and keeps its reviews. An address has one claiming account at a time, which replaces the ADR 0004 rule that allowed several.

### Confirmed and unconfirmed parties

A payment can name someone who had no part in it. A seller can type a stranger's email at checkout, and anyone can send a small amount to a stranger's wallet. Each review therefore records whether the reviewed party took part:

| Reviewed party | Confirmed by the payment itself? |
| --- | --- |
| Business charging through its Stripe account | Yes |
| Customer named by an email address | No, the address was only typed |
| Wallet that sent the payment | Yes, it signed |
| Wallet that received the payment | No |

An unconfirmed party becomes confirmed by accepting the payment from its linked account, or by using its own ticket for it. Claiming a profile does not confirm its payments.

Unconfirmed reviews are published with a label, but do not count in totals or rankings. A seller who wants its ticket to count can ask the customer to accept the payment at checkout.

## Alternatives

- **Customer reviews only**: simpler, and avoids permanent records about private people. It gives sellers no answer to customers who defraud them.
- **Hold reviews until the other side joins**: nobody would join to receive a complaint.
- **Plain hash of the email address**: needs no operators, but exposes addresses to guessing. That conflicts with keeping customer details off-chain.
- **A different salted hash for each review**: the most private, but reviews of one address could not be grouped before it is claimed, and the owner could leave some out.
- **Attach reviews to accounts**: a party could drop its reviews by changing accounts.
- **Publish reviews immediately**: warns others sooner, but lets the second side answer in anger or stay silent out of fear.
- **Open as soon as both sides have posted**: faster, but each side could post just to find out whether the other had.
- **One sealed entry, with no placeholder**: simpler, but posting would itself announce a complaint.
- **Placeholder only when the user wants to review**: has the same problem one step earlier.
- **Author opens the review**: needs no timelock network, but an author could read the other review first and then keep their own closed.
- **Keep the author anonymous to the other party**: not realistic, because the other party knows the payment and can recognize the complaint.
- **Count every review**: a stranger could damage any address for the price of a small payment.

## Threats and limits

- **Retaliation**: sealing stops a seller from answering a review it has seen. It does not stop a seller that expects a complaint, or was threatened with one, from posting first. Retaliation outside Opidex is still possible.
- **Few users**: hiding works only in a crowd. If a week has few placeholders, or mostly unhappy customers use the app, the other party can guess before the deadline that a review was posted, and the choice is no longer blind. Early on, the app must warn users about this.
- **Network traces**: a relay sees who sends entries and when. Users need a choice of relays, and the app must not send an entry at the moment it is written.
- **Late warnings**: nobody sees a complaint until the deadline, so a dishonest seller can keep finding customers in the meantime.
- **Late problems**: faults that appear after the deadline cannot be reviewed.
- **Timelock network**: if enough of its operators cooperate, they can open reviews early. If it shuts down, sealed reviews may never open.
- **Private people**: an unclaimed profile is a permanent record about someone who never agreed to it. Privacy, defamation and consumer reporting law may apply, and a hash of an email address may still be personal data.
- **Guessing**: anyone who knows an address can ask the operators for its ID and see its reviews. This is how lookup works, but it needs rate limits. If the key leaks, every address can be tested by guessing.
- **Operators**: if too many go offline, new email profiles and links stop. The key cannot be replaced without changing every ID.
- **Abandoning an address**: a new email address or wallet starts with no reviews. This is easier for customers than for businesses.
- **Address changes hands**: a reassigned address or expired domain gives its next owner the old reviews.
- **Recognition by others**: a handle, week and rounded amount may still identify someone, as may the text itself. If two parties review each other in the same week, others can guess that the reviews share a payment. Linking an address also ties its received reviews to a public handle.
- **Disclosure by the other party**: it knows who the author is and can tell others. Opidex cannot prevent this.
- **On-chain sellers**: a dishonest seller can leave its wallet unconfirmed, so complaints against it do not count.
- **Intermediaries**: an exchange, router or payment contract may appear as a party. Only direct transfers between two wallets qualify at first.

## Blockers

1. **Naming the business**: a Stripe receipt is sent to the customer, so it should prove the customer's address. It may show only a support email for the business, which the business can type freely. That could direct reviews at someone else. The receipt must prove an identity Stripe controls, such as the Stripe account ID. A business profile would then use that ID, and claiming it would need proof of controlling the account.
2. **Proof for the seller**: the seller does not receive the customer's receipt. It needs its own signed evidence that contains the customer's address and the same payment ID.
3. **Hidden posting**: a prototype must show that placeholders and entries cannot be connected before the deadline, and that the proofs run in an ordinary browser. Someone must pay the relay without identifying the author.
4. **Shared hash key**: computing an ID and checking it inside the email proof must work in an ordinary browser.
5. **Legal review**: a lawyer must approve permanent reviews of private people before this is built.
6. **ADR 0004**: its own blockers apply here too.

## Open questions

- Is 60 days long enough for services paid in advance?
- How many placeholders does a week need before posting is safely hidden? Should the app hold back or warn below that number?
- Should reviews of customers be public, or visible only to someone who already knows the address?
- How can a complaint about an unconfirmed on-chain seller count? A minimum payment or burned fee would make abuse expensive, but not impossible.
- How does the reviewed party learn about an unclaimed profile, given that Opidex does not hold its email address?

## Consequences

- The review record must drop the public payment key, exact amount and exact payment date that the current contract stores.
- Opidex would cover both sides of a trade. The product description, invariants and ranking must say so.
- Every review is delayed until its deadline, including when the other side never joins. Payments older than the deadline cannot be reviewed.
- The app must record placeholders and send blank entries for payments nobody complains about, which costs gas for each one.
- The contract must record placeholders and sealed entries, track tickets by side, open profiles without an attested name, and store claims and confirmations. This needs a new deployment.
- The key operators are a new trusted group. They cannot write, change or remove reviews, but they can block new email profiles.
- Reviews of customers through Stripe will often be unconfirmed, so they will carry less weight than reviews of businesses.
