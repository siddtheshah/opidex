# Opidex task list

Claim and complete items as described in [AGENTS.md](AGENTS.md). Open findings are in [ISSUES.md](ISSUES.md).

## Order of work

Set by the project owner. Build the core functions in this order, in the contract, attestor and client. Build the apps once all four work.

1. [Create and claim profiles](#1-create-and-claim-profiles): works on localnet for email accounts.
2. [Report transactions](#2-report-transactions): works on localnet with mocked payments.
3. [Post reviews](#3-post-reviews): works on localnet with mocked payments, for the side that paid.
4. [Filter and search profiles by review score](#4-filter-and-search-profiles): works on localnet for sellers paid by email.
5. [Frontend apps](#5-frontend-apps)

Items under [Before launch](#before-launch) do not hold up this order, unless a step names one.

Existing ADRs are historical records, so do not revise them. Record a changed decision in a new ADR that names the one it replaces.

## Decisions for the project owner

These need a human answer. Tasks that depend on one name it.

- [ ] **Launch niche**: contractors, movers or online electronics.
- [ ] **Refunds**: may a refunded customer still post a review, and is the refund shown?
- [x] **Production network**: Base as primary, compatible with Arbitrum One. Full launch needs at least one L2 mirror. See [ADR 0009](contracts/opidex/adrs/0009-chains-and-continuity.md).
- [x] **Connected emails**: the emails of one profile are visibly connected, and share their reviews and score. See [ADR 0012](contracts/opidex/adrs/0012-profiles-with-several-emails.md).
- [ ] **Email claims**: keep these defaults? The newest mailbox proof replaces the old claim, a claim lasts 365 days, and a profile that loses an email keeps its reviews so far. See [ADR 0012](contracts/opidex/adrs/0012-profiles-with-several-emails.md).
- [ ] **Key watchers**: which independent people or groups can block a false email signing key, and which take over if Opidex stops? See [ADR 0004](contracts/opidex/adrs/0004-linked-transaction-accounts.md#signing-keys).
- [ ] **Manifest signers**: who signs the public list of chains and contracts, and how many signatures does it need? See [ADR 0009](contracts/opidex/adrs/0009-chains-and-continuity.md).
- [ ] **Seller replies**: may a business answer a review, and where is the answer stored?
- [x] **Signing keys**: Opidex manages the list of email signing keys first, with 7 days' notice. Independent signers take over before full launch. See [ADR 0004](contracts/opidex/adrs/0004-linked-transaction-accounts.md).
- [ ] **Reviews of customers**: may a business review a private person, and who can see it? See [ADR 0005](contracts/opidex/adrs/0005-symmetric-review-tickets.md).
- [x] **Volume fee**: sales count towards a seller's score only after the seller pays a fee on them. See [ADR 0015](contracts/opidex/adrs/0015-profile-index-and-score.md).
- [ ] **Posting fees**: what rate does a seller pay to count volume, and is it the same for card and on-chain payments? Localnet uses 5% as a placeholder. See [ADR 0006](contracts/opidex/adrs/0006-privacy-and-anonymity.md).

## Done: localnet proof of concept

**Checkpoint:** a registered profile submits a review to an entity profile using a transaction ID and mocked transaction data. Verify with `npm run localnet:verify`.

- [x] [Completed: Claude-Bootstrap] Set up the workspace, agent protocol, `.code-skills` submodule, decision records and install guide.
- [x] [Completed: Claude-Bootstrap] Write the Ethereum contract for registered and unofficial profiles, attested payments and permanent reviews, with one review per payment.
- [x] [Completed: Claude-Bootstrap] Build the attestor with a mocked payment source, signed payment records and an Arweave relay.
- [x] [Completed: Claude-Bootstrap] Run Ethereum, Arweave and the attestor locally with one command, and test the checkpoint end to end.
- [x] [Completed: Claude-Bootstrap] Build a web app to register, browse profiles, submit a review and read it back with its hash checked.

## 1. Create and claim profiles

- [x] [Completed: Claude-Profiles] Let anyone create an unclaimed profile for an email account, and let whoever controls the account claim it. One registered profile can claim several. Use mocked mailboxes on localnet, and record how this fits ADRs 0004 to 0007.
- [x] [Completed: Claude-Profiles] Prototype the email link proof in a browser and measure proving time. A claim takes about 15 seconds in desktop Chromium with four threads.
- [x] [Completed: Claude-Profiles] Replace the mocked mailbox with a real proof of control: a signed message that names the claim and comes from the untagged email. The contract checks a zero-knowledge proof of it, on localnet. See [ADR 0010](contracts/opidex/adrs/0010-email-proofs.md).
- [x] [Completed: Claude-Profiles] Add email links to the contract, with expiry, renewal and unlinking from either side. Built as hidden claims, see [ADR 0008](contracts/opidex/adrs/0008-email-profiles.md).
- [x] [Completed: Claude-Profiles] Run `competitive-review` on email profiles and one-sided reviews, and fix all nine findings.
- [x] [Completed: Claude-Profiles] Let one claimed profile hold several emails, and absorb an unclaimed email with its reviews after a proof of control. Any of the emails leads to the same profile. See [ADR 0012](contracts/opidex/adrs/0012-profiles-with-several-emails.md).
- [ ] Let a profile claim addresses as well as email accounts, with a signature from each, following [ADR 0008](contracts/opidex/adrs/0008-email-profiles.md).
- [ ] Limit how fast anyone can look up emails and create email profiles, without recording who asked.
- [ ] Let a business claim its profile by connecting Stripe with read-only access. Never charge for it.
- [ ] Link the profiles of a business that starts again with a new Stripe merchant ID, with public evidence and a way to dispute the link.
- [ ] Resolve one business that appears under several payment sources or names.
- [ ] Decide on profile recovery and whether a reviewer can use a fresh address per review.

### Email proof beyond localnet

- [x] [Completed: Claude-Profiles] Claim a profile on localnet with a message from a real Gmail account, using `npm run localnet:email-test`. Gmail does not sign the sender's own copy. See [ADR 0012](contracts/opidex/adrs/0012-profiles-with-several-emails.md#what-a-real-gmail-message-showed).
- [ ] Try email proofs with the other main mail providers, each as an `EmailProvider` in `scripts/localnet/email-providers`, such as Outlook.com, Proton Mail, Yahoo and iCloud: load their DKIM keys, and check the header length, the sender formats and that they sign with relaxed headers.
- [ ] Get an independent audit of the email proof circuit, and drop the patch to noir-bignum once a release supports Noir 1.x.
- [ ] Monitor the signing keys of Stripe and the main mail providers in DNS, and publish a dated history. Start early, to learn how often they change. Check whether `stripe.com` uses DNSSEC.
- [ ] Build the registry of email signing keys, managed by Opidex, with a 7-day delay, blocking, suspension and takeover. Claims must read it instead of the key list fixed at deployment. Test that no change affects an existing review. *Needs: Key watchers.*
- [ ] Hand the registry to independent signers before full launch, and test that it cannot be handed back. *Needs: Key watchers.*
- [ ] Design open key management, where anyone can prove a key from DNS without named signers.
- [ ] Add an optional relay that creates link proofs from incoming email.

## 2. Report transactions

Tickets, reviews and volume all start from one report of a payment. [ADR 0007](contracts/opidex/adrs/0007-transaction-reports.md) describes the design. Its blockers are still open, so start on localnet with mocked payments.

New record formats should follow the replay rules in [ADR 0009](contracts/opidex/adrs/0009-chains-and-continuity.md): no chain ID, any sender, and no expiring approvals. Where that differs from ADRs 0004 to 0007, record the choice in a new ADR.

- [x] [Completed: Claude-Reports] Let either side of a mocked payment report it, from the client to the contract on localnet. Both reports of one payment count once. See [ADR 0011](contracts/opidex/adrs/0011-reporting-on-localnet.md).
- [x] [Completed: Claude-Reports] Encrypt reports, so that both sides can read them and outsiders cannot.
- [ ] Extend encrypted reports to on-chain payments, where the transaction ID and addresses are public, so the keys need an extra secret.
- [ ] Send reports in weekly batches, so that their time does not hint at who reported.
- [ ] Find a report without the attestor and without trying every one. An index or a date range would do.
- [ ] Report every provable payment automatically from both the seller's software and the customer's app.

### Payment proof

The biggest unknown is whether a Stripe receipt proves the merchant, amount and payment ID without the seller's help. Settle that before building on it. Background is in [ADR 0002](contracts/opidex/adrs/0002-payment-attestations.md) and [ADR 0004](contracts/opidex/adrs/0004-linked-transaction-accounts.md).

- [x] [Completed: Claude-Receipts] Save one real Stripe receipt as an `.eml` file outside the repository, and record which fields its DKIM signature covers. Done for a receipt sold through Link, see [ADR 0014](contracts/opidex/adrs/0014-receipt-proofs.md).
- [ ] Check a Link receipt from a second seller, to confirm that the merchant ID is the seller's.
- [ ] Later: support receipts sent from `stripe.com`. Link is the only format for now, as the project owner decided.
- [ ] Using the real receipt from the item above, check whether a resent copy can be told apart, and whether the signature covers the payment ID and a tagged recipient email.
- [ ] Using both sides' evidence for one real Stripe payment, check whether each side can get the same payment ID.
- [ ] Using a real Stripe payment, record what the receipt proves about the business, and which signed evidence the seller holds that names the customer and the same payment ID.
- [ ] Build a checker that verifies the DKIM signature and extracts merchant, amount, currency, date and payment ID. Test altered, forwarded and re-signed messages, and expired DKIM keys.
- [ ] Add a Stripe receipt `PaymentSource` that requires the original receipt, so a transaction ID alone is not enough to claim a payment.
- [ ] Handle receipts sent from a merchant's own domain, or not sent at all. Label weaker proof separately.
- [ ] Prove a payee's email from real payment evidence. Mocked payments can already name one.
- [x] [Completed: Claude-Receipts] Prototype checking receipts in a zero-knowledge proof. It covers the whole receipt, for payments sold through Link. See [ADR 0014](contracts/opidex/adrs/0014-receipt-proofs.md).
- [ ] Connect receipt proofs to reports: generate the Solidity verifier, check the proof in the contract, and let the attestor open the commitment.
- [ ] Make receipt proofs in the web app, with progress and the 67 MB of public points.
- [ ] Accept receipts from sellers whose names have letters outside ASCII, `=` or double spaces. The subject writes them differently.
- [ ] Find out which currency "$" means on a receipt.
- [ ] Leave payments between two emails of one profile out of counted volume. They cost the same fee as any invented sale, see [ADR 0015](contracts/opidex/adrs/0015-profile-index-and-score.md).
- [ ] Add on-chain payments as a source. Label them separately from card payments.

### Volume

Businesses can publish totals, but a person's spending must never become traceable. See [ADR 0006](contracts/opidex/adrs/0006-privacy-and-anonymity.md).

- [ ] Record total card-backed volume and transaction count for official profiles, by currency and period. Show how fresh the figures are.
- [ ] Prototype private volume totals. Prove at least N payments and V volume from a quarter's pool of reports, and test that no payment counts twice. ADR 0006 assumes an ordinary computer can do this.
- [ ] Choose the minimum payments, minimum customers and rounding for published totals. Test them against someone who knows some of the payments.
- [ ] Work out what it costs to fake a given complaint rate. *Needs: Posting fees.*

## 3. Post reviews

- [x] [Completed: Claude-Profiles] Let a complaint name its payee by email, and create the unclaimed profile if there is none. Whoever claims the profile takes over its reviews.
- [x] [Completed: Claude-Reviews] Require a payment report for every review, from a profile that holds the email that paid. Refuse reviews between two emails of one profile, stop publishing the exact amount and date, and find the right report after a correction is undone. See [ADR 0013](contracts/opidex/adrs/0013-reviews-from-reports.md).
- [ ] Resume a submission that failed after the Arweave upload. Reuse the stored text and keep the customer's draft.
- [ ] Apply the refund decision, including payments refunded after a review is posted. *Needs: Refunds.*
- [ ] Limit each payment to one relayed upload, and add rate limits to the attestor.
- [ ] Let the attestor approve only one record per payment, ever. Test restarts, retries and simultaneous requests.
- [ ] Add seller replies. *Needs: Seller replies.*
- [ ] Decide on evidence such as photos, and support for languages other than English.

### Tickets for both sides

Each side of a payment can review the other, even if the other has not joined. [ADR 0005](contracts/opidex/adrs/0005-symmetric-review-tickets.md) describes the design. *Sealed reviews, and reviews written by a business, need: Reviews of customers.*

- [ ] Track used tickets by payment and side in the contract. Test that neither side can use up the other's ticket.
- [ ] Decide how a merchant's ticket and a receipt for the same payment count once, without letting a merchant use up its customer's ticket.
- [ ] Let customers claim tickets from receipts. The ticket goes to the owner of the email account, whatever the tag says ([ADR 0008](contracts/opidex/adrs/0008-email-profiles.md)). Test missing, wrong and removed tags.
- [ ] Let a cooperating merchant issue a ticket from its own address.
- [ ] Show on each review which kind of proof it used.
- [ ] Label reviews of unconfirmed parties, and leave them out of totals and rankings until the party accepts the payment.
- [ ] Prototype the shared-key email hash. Check that the operators never see the email and that the result can be verified inside the email proof.
- [ ] Prototype placeholders and sealed entries. Check that nobody can connect the two before the deadline, and that anyone can open an entry after it.
- [ ] Send blank entries for unused placeholders. Measure the gas cost per payment.
- [ ] Set the smallest weekly crowd that hides a review, and warn the user below it.
- [ ] Add sealed reviews to the contract and client. Test late, duplicate, blank, unreadable and ticketless entries.
- [ ] Create a missing email profile when a sealed review opens. Unsealed reviews already do, see [ADR 0008](contracts/opidex/adrs/0008-email-profiles.md).

### Reviewer privacy

See [ADR 0006](contracts/opidex/adrs/0006-privacy-and-anonymity.md).

- [ ] Limit opened reviews to the details ADR 0006 allows. Test that outsiders cannot recover the payment ID, exact amount, exact date, email or author, including from volume totals.
- [ ] Test that the other party cannot tell from the ticket mark whether a review was posted.
- [ ] Add author codes, and test that one author's reviews of different profiles cannot be connected.
- [ ] Replace the handle in checkout tags with a different code for each seller.
- [ ] Back up payment proofs with encryption that only the user can open.

## 4. Filter and search profiles

The review score comes from complaints compared with transactions, never from star ratings. See [ADR 0003](contracts/opidex/adrs/0003-negative-only-through-ranking.md).

- [x] [Completed: Claude-Search] Count a seller's sales towards their score for a burned fee. See [ADR 0015](contracts/opidex/adrs/0015-profile-index-and-score.md).
- [x] [Completed: Claude-Search] Combine complaint rate and sales volume in one score, so that one complaint in 2 sales does not rank like 500 in 1,000. Publish the formula and test edge cases. See [ADR 0015](contracts/opidex/adrs/0015-profile-index-and-score.md).
- [ ] Choose with real data how much money counts as one observation in the score. It is $100 now. Decide whether one large sale should count for less than many small ones.
- [ ] Group refunded payments separately: take them out of the counted volume, and keep their reviews visible in a refunded group. *Needs: a proof of refund.*
- [ ] Compare recent sales and complaints, not only totals of all time.
- [ ] Later: build an indexer that rebuilds all profiles, reviews and rankings from chain data alone. The on-chain index should be quick enough up to about ten thousand profiles.
- [x] [Completed: Claude-Search] Filter, sort and search profiles by review score, reading an on-chain index that each review updates.
- [ ] Let a business with a merchant ID count its sales, once a registered profile can claim it.
- [ ] Show a seller's complaint rate beside the rate of the whole quarter's pool. Test small and polluted pools.
- [ ] Enforce negative-only reviews through the ranking protocol. Specify how praise and off-topic text are detected and kept out of rankings, since nobody can delete them. Follow [ADR 0003](contracts/opidex/adrs/0003-negative-only-through-ranking.md).
- [ ] Add categories for the launch niche. *Needs: Launch niche.*

## 5. Frontend apps

Start these once the four core functions work. The current web app is a demo of the localnet flow.

- [ ] Build the apps for creating and claiming profiles, reporting transactions, posting reviews, and searching by review score. Decide first whether they are one app or several.
- [ ] Let the web app review a business that has no profile yet. Look up the business from the transaction ID and show its name before publishing. The client already opens the profile.
- [ ] Support browser wallets such as MetaMask. Check the network and handle rejected requests and address changes.
- [ ] Add sign-up for people without crypto, using an embedded wallet and sponsored gas. Limit sponsorship to verified payments. Passkey wallets wait for an open question in [ADR 0009](contracts/opidex/adrs/0009-chains-and-continuity.md).
- [ ] Warn about personal information in a draft before it becomes permanent.
- [ ] Tell reviewers before publishing that the other party will probably recognize them. Hiding the author from that party is not a goal.
- [ ] Add a developer console like comfi's `apps/testing` to create mocked transactions, switch addresses and simulate failures without editing fixtures.

## Before launch

### Repository

- [x] [Completed: Claude-Bootstrap] Create `next-release` as the primary development branch. `main` stays the default and holds stable releases.
- [x] [Completed: Siddhant] Protect `main`: pull requests only, with passing CI, resolved conversations and merge commits.
- [x] [Completed: Claude-CI] Add CI that checks out submodules and runs `npm test`, `npm run typecheck`, `npm run build` and `npm run test:e2e`.
- [ ] Stop localnet tests from failing when another process takes a port they picked. This failed [a CI run](https://github.com/siddtheshah/opidex/actions/runs/53158203241) on a change to documents only.
- [ ] Replace or isolate arlocal. Its last release was in 2024 and its old dependencies cause most `npm audit` findings.

### Contract upgradeability

The current contract cannot be upgraded, so any fix or lost attestor key means a new deployment. The design notes warn that whoever holds an upgrade key can change the rules.

- [ ] Choose an upgrade approach and record it in a new ADR that builds on [ADR 0001](contracts/opidex/adrs/0001-ethereum-and-arweave.md). Compare versioned deployments behind a registry, a timelocked proxy, and upgrades that need several independent signers.
- [ ] Guarantee that no upgrade can edit, delete or hide an existing review, or let a used payment be reviewed again. Test each guarantee against an upgraded contract.
- [ ] Carry profiles, used payments and reviews across versions, and let the client and indexer read all versions as one history.
- [ ] Rehearse an upgrade and an attestor key replacement on localnet, with public notice before either takes effect.

### Chains and continuity

Base is the primary chain, and every record can be replayed on others. See [ADR 0009](contracts/opidex/adrs/0009-chains-and-continuity.md). Portable records must be finished before the first real review.

- [ ] Check with a real bundling service that an Arweave upload's ID can be fixed before it is sent, and that the text is later found by that ID.
- [ ] Decide how a lost, stolen or blocked attestor is replaced while old records stay valid. Settle it together with the contract upgrade approach.
- [ ] Make reviews, profiles and handles portable: signatures without a chain ID, any sender, no expiring approvals, and reviews without a registered handle. Test replay in both directions on two local chains.
- [ ] Make email claims portable. The code in the claim email now names one chain, one contract and a recent block, so a claim cannot be replayed on a mirror. See [ADR 0010](contracts/opidex/adrs/0010-email-proofs.md#blockers). Decide what replaces the block as proof that the email is recent, and count the 365 days from the signed date. Claiming and releasing must also work from any sender, with the owner's signature.
- [ ] Let reviewers save their own signed record and submit it without Opidex.
- [ ] Run the contract tests against the rules of both Base and Arbitrum in CI.
- [ ] Publish the record archive, and rebuild a fresh chain from it without host access.
- [ ] Build the open source mirroring tool, and show publicly how far each mirror is behind.
- [ ] Read from several chains in the client, count each payment once and flag conflicts.
- [ ] Submit a record through Ethereum, without the sequencer, on Base and Arbitrum. Record the steps and the delay.
- [ ] Publish the signed manifest and static build in several places, and let users choose their own chain connections and gateways. *Needs: Manifest signers.*
- [ ] Rehearse the continuity plan before full launch, then every six months. Publish the results.

### Review content

- [ ] Fund and monitor a production Arweave wallet. Check cost, confirmation time and what happens to uploads that never confirm.
- [ ] Read from several Arweave gateways, falling back when one is unavailable or returns altered text.

### Moderation and legal

- [ ] Have an internet or media lawyer review permanent storage, liability and the site's own labels before launch.
- [ ] Publish narrow categories for hiding content on the website: illegal content, private information and court orders.
- [ ] Hide content only through a public, append-only log. Show readers that something was hidden and why.
- [ ] Write terms, a privacy notice and a consent step that make permanence clear.

### Security and trust

- [ ] Write a threat model covering bought silence, review extortion, seller self-reviews, fake volume and attestor misuse.
- [ ] Protect the attestor key in a managed signer, and decide how to replace a lost or leaked key without giving the host control over reviews. Consider requiring several attestors.
- [ ] Log attestor decisions publicly without exposing transaction IDs or customers.
- [ ] Add fuzz and invariant tests for the contract: used payments match reviews, and counts and volumes match their sums.
- [ ] Get an independent contract audit before mainnet.

### Deployment

- [ ] Deploy to a public testnet with mocked payments clearly labeled, and publish the verified contract source. Use both Base Sepolia and Arbitrum Sepolia, and measure what a review and an email claim cost on each.
- [ ] Refuse to run the mocked payment source on a production chain.
- [ ] Deploy the attestor and web app with monitoring, backups and an incident guide.
- [ ] Publish a static build that works against any gateway, so the site survives without the host.
