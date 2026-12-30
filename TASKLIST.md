# Opidex task list

Claim and complete items as described in [AGENTS.md](AGENTS.md). Open findings are in [ISSUES.md](ISSUES.md).

## Decisions for the project owner

These need a human answer. Tasks that depend on one name it.

- [ ] **Launch niche**: contractors, movers or online electronics.
- [ ] **Refunds**: may a refunded customer still post a review, and is the refund shown?
- [ ] **Production network**: Ethereum mainnet or an L2 such as Base.
- [ ] **Seller replies**: may a business answer a review, and where is the answer stored?
- [ ] **Link records**: are account links public on-chain, or held by the attestor? See [ADR 0004](contracts/opidex/adrs/0004-linked-transaction-accounts.md).
- [ ] **Ticket disputes**: what happens when a customer says their review ticket went to the wrong account?

## Localnet proof of concept

**Checkpoint:** a registered account submits a review to an entity profile using a transaction ID and mocked transaction data. Verify with `npm run localnet:verify`.

- [x] [Completed: Claude-Bootstrap] Set up the workspace, agent protocol, `.code-skills` submodule, decision records and install guide.
- [x] [Completed: Claude-Bootstrap] Write the Ethereum contract for accounts, unofficial profiles, attested payments and permanent reviews, with one review per payment.
- [x] [Completed: Claude-Bootstrap] Build the attestor with a mocked payment source, signed payment records and an Arweave relay.
- [x] [Completed: Claude-Bootstrap] Run Ethereum, Arweave and the attestor locally with one command, and test the checkpoint end to end.
- [x] [Completed: Claude-Bootstrap] Build a web app to register, browse profiles, submit a review and read it back with its hash checked.
- [ ] Let the web app review a business that has no profile yet. Look up the business from the transaction ID and show its name before publishing. The client already opens the profile.
- [ ] Add a developer console like comfi's `apps/testing` to create mocked transactions, switch accounts and simulate failures without editing fixtures.
- [ ] Resume a submission that failed after the Arweave upload. Reuse the stored text and keep the customer's draft.

## Repository

- [x] [Completed: Claude-Bootstrap] Create `next-release` as the primary development branch. `main` stays the default and holds stable releases.
- [ ] Protect `main` so that it changes only through reviewed merges from `next-release`.
- [x] [Completed: Claude-CI] Add CI that checks out submodules and runs `npm test`, `npm run typecheck`, `npm run build` and `npm run test:e2e`.
- [ ] Replace or isolate arlocal. Its last release was in 2024 and its old dependencies cause most `npm audit` findings.

## Payment proof

The biggest unknown is whether a Stripe receipt proves the merchant, amount and payment ID without the seller's help. Settle that before building on it. Follow [ADR 0002](contracts/opidex/adrs/0002-payment-attestations.md).

- [ ] Save one real Stripe receipt as an `.eml` file outside the repository, and record which fields its DKIM signature covers.
- [ ] Build a checker that verifies the DKIM signature and extracts merchant, amount, currency, date and payment ID. Test altered, forwarded and re-signed messages, and expired DKIM keys.
- [ ] Add a Stripe receipt `PaymentSource` that requires the original receipt, so a transaction ID alone is not enough to claim a payment.
- [ ] Handle receipts sent from a merchant's own domain, or not sent at all. Label weaker proof separately.
- [ ] Apply the refund decision, including payments refunded after a review is posted. *Needs: Refunds.*
- [ ] Prototype checking receipts in a zero-knowledge proof, to remove the trusted attestor.
- [ ] Add on-chain payments as a source, with a burned fee to make fake volume expensive. Label them separately from card payments.

## Linked transaction accounts

When a merchant cooperates, a two-way link decides in advance which account gets the review ticket. Customers of other merchants use one-sided proof from the section above. Follow [ADR 0004](contracts/opidex/adrs/0004-linked-transaction-accounts.md).

- [ ] Confirm in Stripe's documentation and a test account that customer IDs belong to one merchant, and which permissions a Stripe App needs to write customer metadata.
- [ ] Add link records with start and end times, and at most one active link per transaction account. Settle account recovery and the contract upgrade approach first. *Needs: Link records.*
- [ ] Mock linking on localnet: the account signs, the customer confirms a code, and the merchant writes the Opidex account to the mocked customer.
- [ ] Attest a linked payment only for the account linked when it was paid, whichever proof is presented. Test unlinking, relinking, edited metadata and a mismatched email address.
- [ ] Build a Stripe App that writes the customer's side of the link, and lets the merchant check which account will get the ticket before charging.
- [ ] Link on-chain wallets to an Opidex account with a signature from each.
- [ ] Show on each review whether it came from a linked account or one-sided proof.
- [ ] Before linking, tell customers that the merchant will see their Opidex account and its reviews.
- [ ] Give customers a way to dispute a misdirected ticket. *Needs: Ticket disputes.*

## Entity profiles and volume

- [ ] Let a business claim its profile by connecting Stripe with read-only access. Never charge for it.
- [ ] Record total card-backed volume and transaction count for official profiles, by currency and period. Show how fresh the figures are.
- [ ] Show the ratio of reviewed volume to total volume on official profiles. Keep "volume undisclosed" on unofficial ones.
- [ ] Link the profiles of a business that opens a new Stripe account, with public evidence and a way to dispute the link.
- [ ] Resolve one business that appears under several payment sources or names.

## Ranking and discovery

- [ ] Enforce negative-only reviews through the ranking protocol. Specify how praise and off-topic text are detected and kept out of rankings, since nobody can delete them. Follow [ADR 0003](contracts/opidex/adrs/0003-negative-only-through-ranking.md).
- [ ] Specify a ranking by transaction count and by value, adjusted for sample size. One complaint in 2 sales must not rank like 500 in 1,000. Publish the formula and test edge cases.
- [ ] Build an indexer that rebuilds all profiles, reviews and rankings from chain data alone, so anyone can check or host them.
- [ ] Add search, categories and sorting for the launch niche. *Needs: Launch niche.*

## Accounts and wallets

- [ ] Support browser wallets such as MetaMask. Check the network and handle rejected requests and account changes.
- [ ] Add sign-up for people without crypto, using a passkey or embedded wallet and sponsored gas. Limit sponsorship to verified payments.
- [ ] Decide on account recovery and whether a reviewer can use a fresh address per review.
- [ ] Warn reviewers before publishing that the seller may recognize them from the amount and date. Consider storing rounded values.

## Review content

- [ ] Fund and monitor a production Arweave wallet. Check cost, confirmation time and what happens to uploads that never confirm.
- [ ] Limit each payment to one relayed upload, and add rate limits to the attestor.
- [ ] Read from several Arweave gateways, falling back when one is unavailable or returns altered text.
- [ ] Warn about personal information in a draft before it becomes permanent.
- [ ] Decide on evidence such as photos, and support for languages other than English.
- [ ] Add seller replies. *Needs: Seller replies.*

## Contract upgradeability

The current contract cannot be upgraded, so any fix or lost attestor key means a new deployment. The design notes warn that whoever holds an upgrade key can change the rules.

- [ ] Choose an upgrade approach and record it in an ADR that updates [ADR 0001](contracts/opidex/adrs/0001-ethereum-and-arweave.md). Compare versioned deployments behind a registry, a timelocked proxy, and upgrades that need several independent signers.
- [ ] Guarantee that no upgrade can edit, delete or hide an existing review, or let a used payment be reviewed again. Test each guarantee against an upgraded contract.
- [ ] Carry accounts, profiles, used payments and reviews across versions, and let the client and indexer read all versions as one history.
- [ ] Rehearse an upgrade and an attestor key replacement on localnet, with public notice before either takes effect.

## Moderation and legal

- [ ] Have an internet or media lawyer review permanent storage, liability and the site's own labels before launch.
- [ ] Publish narrow categories for hiding content on the website: illegal content, private information and court orders.
- [ ] Hide content only through a public, append-only log. Show readers that something was hidden and why.
- [ ] Write terms, a privacy notice and a consent step that make permanence clear.

## Security and trust

- [ ] Write a threat model covering bought silence, review extortion, seller self-reviews, fake volume and attestor misuse.
- [ ] Protect the attestor key in a managed signer, and decide how to replace a lost or leaked key without giving the host control over reviews. Consider requiring several attestors.
- [ ] Log attestor decisions publicly without exposing transaction IDs or customers.
- [ ] Add fuzz and invariant tests for the contract: used payments match reviews, and counts and volumes match their sums.
- [ ] Get an independent contract audit before mainnet.

## Deployment

- [ ] Deploy to a public testnet with mocked payments clearly labeled, and publish the verified contract source. *Needs: Production network.*
- [ ] Refuse to run the mocked payment source on a production chain.
- [ ] Deploy the attestor and web app with monitoring, backups and an incident guide.
- [ ] Publish a static build that works against any gateway, so the site survives without the host.
