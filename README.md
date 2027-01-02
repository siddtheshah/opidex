# Opidex

Opidex is a review site where no business can pay or befriend the host to clean up its record. A customer proves a real payment, then posts a negative review that nobody can edit or delete.

- **Negative reviews only.** There is nothing to gain from fake praise. Ranking will enforce this later; the contract does not check it.
- **One payment, one review.** The contract accepts each payment once.
- **Permanent.** Ethereum holds the review record. Arweave holds the text, and the contract stores its hash.
- **No host override.** The contract has no owner, upgrade, edit or delete function.

Opidex is a localnet proof of concept. Payments are mocked, and reviews based on them are marked "Mocked payment" on-chain.

## Try it

You need Node.js 22.18 or later. Both local chains are installed by npm.

```bash
git clone --recurse-submodules https://github.com/siddtheshah/opidex.git
```

```bash
cd opidex && npm install
```

```bash
npm run localnet:setup
```

Leave that running and start the web app in a second terminal:

```bash
npm run dev
```

Open the URL Vite prints, register a profile, and claim `alex@example.com` under **Email profiles** with the mailbox password `mock-alex`. Then choose **Northwind Movers**, and submit a complaint with the transaction ID `pi_mock_northwind_001` and that email. See the [installation guide](INSTALL.md) for other transactions, ports and troubleshooting.

## How a review is published

1. The customer registers a profile, with a handle, and claims the email they paid with.
2. They enter the transaction ID and that email on a business's profile.
3. The attestor looks up the payment and signs a ticket, the right to review this payment once.
4. If nobody has reported the payment yet, the app [reports it](#transaction-reports).
5. The attestor's relay stores the review text on Arweave. The browser downloads it again and checks the hash.
6. The customer's address sends the ticket, the Arweave ID and the hash to the contract. The contract checks the report and its deadline, and that the customer's profile holds the email that paid but not the one that was paid. Then it marks the ticket as used and adds the review to the profile.

Readers see the week of the payment and an amount rounded to one digit, such as $1,000 for $1,280. See [ADR 0013](contracts/opidex/adrs/0013-reviews-from-reports.md) for the design.

## Email profiles

A profile can also belong to an email account. Anyone can create one for any email account, and it stays unclaimed until someone proves that they control the mailbox. One registered profile can claim several email accounts. Each one brings its reviews, and looking up any of them leads to the same profile with all of them.

Reviews belong to the profile. A customer can complain about someone who has never joined, which creates the unclaimed profile, and whoever claims it later takes over its complaints.

The chain stores a keyed hash instead of the email. It shows which registered profile holds it, so anyone who knows two emails of one profile can see that they belong together. See [ADR 0008](contracts/opidex/adrs/0008-email-profiles.md) and [ADR 0012](contracts/opidex/adrs/0012-profiles-with-several-emails.md) for the design.

### How an email account is claimed

1. The app shows a subject line that names the claim. The owner sends a message with it from the email account.
2. The mail provider signs the message, as providers do for all outgoing mail (DKIM).
3. The browser turns the signed message into a zero-knowledge proof, in the style of [ZK Email](https://zk.email). The message never leaves the device.
4. The owner's address submits the proof. The contract checks it and adds the email to their profile, without learning the email.

On localnet, a small mail server plays the part of the mail providers. Try `alex@example.com` with the mailbox password `mock-alex`. The signatures and proofs are real. To claim a profile with a message from a real Gmail account, see [Test with a real mailbox](INSTALL.md#test-with-a-real-mailbox). Other real providers do not work yet. See [ADR 0010](contracts/opidex/adrs/0010-email-proofs.md).

## Search and score

The contract keeps a list of every reviewed profile with its totals, and the page reads it directly, without a server. Readers search by name, filter and sort.

Profiles are ranked by a **score**, where lower is better. It combines the complaint rate with the sales volume behind it. Every complaint counts by the amount of its payment, not as one complaint. With the same complaints, more volume always gives a lower score. A seller with a large volume scores close to their plain complaint rate, and a profile without any record scores 57.7%. Sales count only once the seller has paid a fee on them, and the fee is burned, so inventing sales costs real money. Complaints always count. Without counted sales, they push the score towards 100%, the worst. See [ADR 0015](contracts/opidex/adrs/0015-profile-index-and-score.md) for the formula and its limits.

## Transaction reports

Either side of a completed payment can report it, even if the other side has never joined. The report goes on-chain encrypted, and besides the attestor only the two sides can open it, each with the transaction ID and its own email or merchant ID. Everyone else sees that some payment was reported, and when the time to review it ends. If both sides report a payment, it counts once.

Reports work from the client library on localnet: see `reportTransaction` and `findReport` in [`client.ts`](packages/protocol/src/client.ts). Every review needs one. See [ADR 0011](contracts/opidex/adrs/0011-reporting-on-localnet.md) for the design.

## Workspace

| Package | Path | Purpose |
| --- | --- | --- |
| `@opidex/web` | [`apps/web`](apps/web) | React app for profiles, search, email claims and reviews |
| `@opidex/attestor` | [`services/attestor`](services/attestor) | Checks payments, signs records and sales totals, and relays text to Arweave, and new email profiles and payment reports to Ethereum |
| `@opidex/protocol` | [`packages/protocol`](packages/protocol) | Shared types, hashing, review format and client |
| `@opidex/email-proof` | [`packages/email-proof`](packages/email-proof) | Circuit and prover for signed emails |
| `@opidex/contracts` | [`contracts/opidex`](contracts/opidex) | Solidity contract and [design decisions](contracts/opidex/adrs/README.md) |

[`scripts/localnet`](scripts/localnet) runs the whole stack and holds the end-to-end checkpoint test. Mocked payments are in [`fixtures/localnet`](fixtures/localnet/transactions.json), along with the localnet mailboxes.

## Checks

| Command | Covers |
| --- | --- |
| `npm test` | Every package, then the review and email flows on fresh local chains |
| `npm run localnet:verify` | Only the review and email flows |
| `npm run typecheck` | All TypeScript |
| `npm run test:e2e` | The review and email flows in a browser |

[CI](.github/workflows/ci.yml) runs all of these, plus the production build, on every pull request and on every push to `main` and `next-release`.

## Contributing

`main` holds the stable version. Development happens on `next-release`, so branch from there and target pull requests at it.

Planned work is in [TASKLIST.md](TASKLIST.md) and known problems are in [ISSUES.md](ISSUES.md). Agents follow [AGENTS.md](AGENTS.md).

Licensed under the [GNU GPL v3](LICENSE).
