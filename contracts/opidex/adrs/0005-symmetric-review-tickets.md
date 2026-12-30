# ADR 0005: Review tickets for both sides, and unclaimed profiles

## Status

Draft, proposed 2026-12-30. Not ready to accept: see [Blockers](#blockers). It builds on the email links in [ADR 0004](0004-linked-transaction-accounts.md), which is also a draft, and changes two of its rules.

## Context

Today only the customer can review, and only a business can have a profile. But both sides of a payment can behave badly, and both can be identified the same way:

- [ADR 0004](0004-linked-transaction-accounts.md) links an Opidex account and an email address in both directions.
- A payment proof can name each side by email address, or by wallet address for an on-chain payment.

Together these connect a payment to an Opidex account on each side. The other side may not have joined Opidex yet, and that must not protect it from a review.

## Decision

### One ticket per side

A **ticket** is the right to review one payment. Each proven payment creates two:

| Ticket | Used by | Reviews |
| --- | --- | --- |
| Payer's | Account linked to the payer's address | Payee |
| Payee's | Account linked to the payee's address | Payer |

- The contract marks tickets as used by payment key and side, so neither side can use up the other's.
- Both tickets follow the same rules: one permanent, negative review, with the same time limit if there is one.
- A payment with the same party on both sides creates no tickets.
- Reviewed volume is counted separately for reviews received as payer and as payee.

If accepted, this changes the product invariant "one payment allows one review" to "one payment allows one review **from each side**".

### Profiles belong to addresses

A review attaches to the reviewed party's email or wallet address, not to an Opidex account. Each address has one profile ID:

- **Wallet**: the chain and the address, which are already public.
- **Email**: a keyed hash of the normalized address. Normalizing puts it in lowercase and removes any `+tag`, so tags cannot create extra profiles.

The same email address must always give the same ID, or its reviews could not be collected before it is claimed. This replaces the salted hash in ADR 0004. The hash needs a secret key because anyone could test guessed addresses against a plain one. Several independent operators hold shares of the key. They compute an ID without seeing the address, and return a proof that the contract can check.

### Unclaimed profiles

1. The first review of an address opens its profile automatically. The reviewed party does not need an account, and its consent is not required.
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
- **Count every review**: a stranger could damage any address for the price of a small payment.

## Threats and limits

- **Retaliation**: a customer may stay silent because the seller can answer with a permanent review. This works against the purpose of Opidex and is the main risk of this ADR.
- **Private people**: an unclaimed profile is a permanent record about someone who never agreed to it. Privacy, defamation and consumer reporting law may apply, and a hash of an email address may still be personal data.
- **Guessing**: anyone who knows an address can ask the operators for its ID and see its reviews. This is how lookup works, but it needs rate limits. If the key leaks, every address can be tested by guessing.
- **Operators**: if too many go offline, new email profiles and links stop. The key cannot be replaced without changing every ID.
- **Abandoning an address**: a new email address or wallet starts with no reviews. This is easier for customers than for businesses.
- **Address changes hands**: a reassigned address or expired domain gives its next owner the old reviews.
- **Recognition**: the two reviews share a payment, so each reveals who wrote the other. Linking an address also ties its received reviews to a public handle.
- **On-chain sellers**: a dishonest seller can leave its wallet unconfirmed, so complaints against it do not count.
- **Intermediaries**: an exchange, router or payment contract may appear as a party. Only direct transfers between two wallets qualify at first.

## Blockers

1. **Naming the business**: a Stripe receipt is sent to the customer, so it should prove the customer's address. It may show only a support email for the business, which the business can type freely. That could direct reviews at someone else. The receipt must prove an identity Stripe controls, such as the Stripe account ID. A business profile would then use that ID, and claiming it would need proof of controlling the account.
2. **Proof for the seller**: the seller does not receive the customer's receipt. It needs its own signed evidence that contains the customer's address and the same payment ID.
3. **Shared hash key**: computing an ID and checking it inside the email proof must work in an ordinary browser.
4. **Legal review**: a lawyer must approve permanent reviews of private people before this is built.
5. **ADR 0004**: its own blockers apply here too.

## Open questions

- **Retaliation**: should both reviews stay sealed until both are written or the time limit passes? This is the recommended direction, but it delays warnings to other customers, and someone must be able to open a sealed review if its author does not.
- Should reviews of customers be public, or visible only to someone who already knows the address?
- How can a complaint about an unconfirmed on-chain seller count? A minimum payment or burned fee would make abuse expensive, but not impossible.
- How does the reviewed party learn about an unclaimed profile, given that Opidex does not hold its email address?

## Consequences

- Opidex would cover both sides of a trade. The product description, invariants and ranking must say so.
- The contract must track tickets by side, open profiles without an attested name, and store claims and confirmations. This needs a new deployment.
- The key operators are a new trusted group. They cannot write, change or remove reviews, but they can block new email profiles.
- Reviews of customers through Stripe will often be unconfirmed, so they will carry less weight than reviews of businesses.
