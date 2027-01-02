# Installation

## Requirements

- Node.js 22.18 or later, which runs the TypeScript files directly
- npm 10 or later
- Linux or macOS on x64 or arm64, or Windows on x64

npm installs everything else at pinned versions: the Solidity compiler, [anvil](https://getfoundry.sh/anvil/overview) (a local Ethereum node) and [arlocal](https://github.com/textury/arlocal) (a local Arweave gateway).

The email proof also needs about 8 MB of public data from the [Aztec Ignition ceremony](https://github.com/AztecProtocol/ignition-verification). It is downloaded once, checked against a pinned hash and kept in `packages/email-proof/points`. Receipt proofs need about 67 MB more, and only when you make one.

## Set up

```bash
npm install
```

If you cloned without `--recurse-submodules`, also fetch the agent workflows:

```bash
git submodule update --init
```

## Run the localnet

```bash
npm run localnet:setup
```

This starts both chains, the attestor and the mail server, deploys the contract, and opens profiles for Northwind Movers and Brightline Contracting. Press Ctrl+C to stop. Every start on the same ports is a clean slate: chain data, the attestor key, the mail signing keys and the Arweave wallet are all replaced.

| Service | Default URL | Override |
| --- | --- | --- |
| Ethereum (anvil) | `http://127.0.0.1:8545` | `OPIDEX_RPC_PORT` |
| Arweave (arlocal) | `http://127.0.0.1:1984` | `OPIDEX_ARWEAVE_PORT` |
| Attestor | `http://127.0.0.1:8788` | `OPIDEX_ATTESTOR_PORT` |
| Mail | `http://127.0.0.1:8789` | `OPIDEX_MAIL_PORT` |

To change a port, copy `.env.example` to `.env`. The web app reads the same file.

## Mocked transactions

| Transaction ID | Email that paid | Business | Result |
| --- | --- | --- | --- |
| `pi_mock_northwind_001` | `alex@example.com` | Northwind Movers | Accepted |
| `pi_mock_northwind_002` | `sam@example.com` | Northwind Movers | Accepted |
| `pi_mock_northwind_pending` | `alex@example.com` | Northwind Movers | Refused: payment not completed |
| `pi_mock_brightline_001` | `alex@example.com` | Brightline Contracting | Accepted |
| `pi_mock_brightline_old` | `alex@example.com` | Brightline Contracting | Refused: paid 90 days ago, so its reviews are closed |
| `pi_mock_voltcart_001`, `pi_mock_voltcart_002` | `alex@work.example`, `sam@example.com` | VoltCart Electronics | Accepted from the client library. It has no profile yet, so the web app doesn't list it. |
| `pi_mock_sam_001`, `pi_mock_sam_002`, `pi_mock_sam_003` | `alex@example.com`, `hello@northwind.example`, `alex@work.example` | None. Paid to `sam@example.com` | Accepted under **Email profiles**, after you find that email |
| `pi_mock_alex_self` | `alex@example.com` | None. Paid to `alex@work.example` | Refused if your profile holds both emails |

The result is for reviews, after your profile has claimed the email that paid. Dates are relative to the day you start the localnet. Every completed payment can also be reported from the client library, by its customer or its payee.

To see a complaint rate, claim `sam@example.com`, find it under **Email profiles**, and enter its three transaction IDs under **Count your sales**. The fee of 5% and the price of ETH are made up for localnet.

Edit [`fixtures/localnet/transactions.json`](fixtures/localnet/transactions.json) and restart the localnet to add more.

## Localnet mailboxes

Anyone can create a profile for any email account. To claim one, send the message that the app asks for. The localnet mail server sends it for you when you enter the mailbox's password, and signs it like a real provider. Your browser then makes the proof, which takes about 15 seconds.

| Email account | Password |
| --- | --- |
| `alex@example.com` | `mock-alex` |
| `alex@work.example` | `mock-alex-work` |
| `hello@northwind.example` | `mock-northwind` |
| `sam@example.com` | `mock-sam` |

Edit [`fixtures/localnet/mailboxes.json`](fixtures/localnet/mailboxes.json) and restart the localnet to add more.

## Test with a real mailbox

This sends one message from a real Gmail account, and claims its profile on a new localnet with it. The message goes to the account itself and to `claims@example.com`, where nobody can receive mail, so Gmail also returns it in a failure notice. The test uses whichever copy is signed, and no second mailbox is needed. The chain, attestor and storage stay on your computer. Only Gmail sees the message and the sign-in. The test also reads Gmail's public signing keys from DNS.

1. Use a test account, not your own. Turn on [2-Step Verification](https://myaccount.google.com/signinoptions/twosv) for it, then create an [app password](https://myaccount.google.com/apppasswords).
2. Copy `.env.email.example` to `.env.email`, which git ignores, and fill in the email and the app password.
3. Run the test. It starts its own localnet, so you don't need `localnet:setup`.

```bash
npm run localnet:email-test
```

The output never shows the email. The original message is kept in `.localnet/email-test/message.eml`, which git also ignores. Delete the app password when you no longer need it.

Gmail is the only provider so far. To add another, implement [`EmailProvider`](scripts/localnet/email-providers/provider.ts) next to `gmail.ts` and list it in `index.ts`. If it allows app passwords, that takes only its settings.

## Browser tests

```bash
npx playwright install chromium
```

```bash
npm run test:e2e
```

To use a Chromium you already have, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` instead of installing one. The tests start their own localnet on separate ports.

## Troubleshooting

- **"Localnet is not reachable" in the web app:** start `npm run localnet:setup` and reload. If you changed ports, restart `npm run dev` too.
- **A port is already in use:** setup stops with an error and leaves the other localnet alone. Stop the other process or set a different port in `.env`.
- **"Downloading the proving points failed":** the first run needs to reach `aztec-ignition.s3.amazonaws.com`. Behind a proxy, set `NODE_USE_ENV_PROXY=1`.
- **A proof is very slow:** the browser is using one thread. Open the app at the URL that Vite prints, not through another server.
- **"The committed circuit was built from its current source" fails:** run `npm run circuit:build` and commit both generated files.
- **"The committed ABI matches the contract source" fails:** run `npm run contracts:build` and commit the updated file.
