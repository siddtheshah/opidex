# ADR 0004: Two-way links between Opidex accounts and transaction accounts

## Status

Proposed, 2026-12-30. Adds to [ADR 0002](0002-payment-attestations.md), which still governs one-sided proof.

## Context

A customer must be able to review a business that does not cooperate. When a business does cooperate, it should know before the sale which Opidex account will receive the review ticket, and that no other account can claim it.

Today an account is only an address and a handle, and the attestor signs for whichever reviewer the request names.

## Decision

Link accounts, not individual transactions. Payments carry no Opidex data.

- A **transaction account** is the account that pays: a Stripe customer at one merchant, or a wallet for on-chain payments. One Opidex account can link many.
- A link is active only when both sides name each other:

| Side | Stripe customer | On-chain wallet |
| --- | --- | --- |
| Opidex account names the transaction account | Signed by the Opidex account | Signed by the Opidex account |
| Transaction account names the Opidex account | The merchant writes the Opidex account to the customer's metadata | Signed by the wallet |

- A Stripe link also needs the customer to confirm a code sent to their email address. The merchant controls the metadata, so metadata alone does not prove the customer's consent.
- A transaction account has at most one active link. Links have start and end times, and a change affects only later payments.
- A **review ticket** is the right to review one payment. It belongs to the account that was linked when the payment was made. The attestor signs for that account only, whichever proof is presented.
- For a Stripe payment to use a link, it must name the linked customer and the confirmed email address.
- The merchant can check that a link is active before charging.
- A payment without an active link uses one-sided proof, such as a Stripe receipt. The merchant is not involved.
- Both routes use the same payment key, so a payment still allows one review. The review shows which route was used.
- Opidex keeps its own dated record of each link. Later metadata edits cannot move a ticket. Raw customer IDs and email addresses stay off-chain, and any public link record uses a keyed hash.

## Alternatives

- **Account IDs in each payment's metadata**: every checkout would have to change, and a payment without them would have no owner.
- **A link declared by one side**: a merchant could assign a customer's ticket to its own account, or a user could claim someone else's customer record.
- **Cooperating merchants only**: businesses could avoid reviews by not taking part.

## Threats and limits

- **Refusing to link**: a merchant can decline or remove a link. The customer keeps one-sided proof for later payments, and tickets already earned do not change.
- **Stealing a ticket**: a merchant could link a customer record to its own account under its own email address. The payment would then lack the real customer's address, and they would get no Stripe receipt. How they dispute this is undecided.
- **Screening customers**: a linked merchant knows the customer's Opidex account and can read its public reviews before selling. Linking must be optional and say this clearly.
- **First purchase**: a Stripe customer ID belongs to one merchant, so the link must be made once per merchant, before payment. Guest payments use one-sided proof.
- **Self-reviews**: a merchant can still pay itself from an account it controls.

## Consequences

- Accounts need separate link records. comfi's `UserAccount` and `WalletLink` are a model, but they run on Solana.
- Merchants need an integration that can write customer metadata, so read-only Stripe access is not enough for linking.
- The attestor must look up links by payment date before it signs.
- One-sided proof still has to be built. Links do not replace it.

## To confirm before acceptance

- That Stripe customer IDs are unique to one merchant account, and which permission a Stripe App needs to write customer metadata.
- Whether links are recorded on-chain or held by the attestor. On-chain links can be checked by anyone, but reveal how many accounts a reviewer has linked.
- How a customer disputes a ticket given to the wrong account.
