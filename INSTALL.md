# Installation

## Requirements

- Node.js 22.18 or later, which runs the TypeScript files directly
- npm 10 or later
- Linux or macOS on x64 or arm64, or Windows on x64

npm installs everything else at pinned versions: the Solidity compiler, [anvil](https://getfoundry.sh/anvil/overview) (a local Ethereum node) and [arlocal](https://github.com/textury/arlocal) (a local Arweave gateway).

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

This starts both chains and the attestor, deploys the contract, and opens profiles for Northwind Movers and Brightline Contracting. Press Ctrl+C to stop. Every start on the same ports is a clean slate: chain data, the attestor key and the Arweave wallet are all replaced.

| Service | Default URL | Override |
| --- | --- | --- |
| Ethereum (anvil) | `http://127.0.0.1:8545` | `OPIDEX_RPC_PORT` |
| Arweave (arlocal) | `http://127.0.0.1:1984` | `OPIDEX_ARWEAVE_PORT` |
| Attestor | `http://127.0.0.1:8788` | `OPIDEX_ATTESTOR_PORT` |

To change a port, copy `.env.example` to `.env`. The web app reads the same file.

## Mocked transactions

| Transaction ID | Business | Result |
| --- | --- | --- |
| `pi_mock_northwind_001` | Northwind Movers | Accepted |
| `pi_mock_northwind_002` | Northwind Movers | Accepted |
| `pi_mock_northwind_pending` | Northwind Movers | Refused: payment not completed |
| `pi_mock_brightline_001` | Brightline Contracting | Accepted |
| `pi_mock_voltcart_001`, `pi_mock_voltcart_002` | VoltCart Electronics | Accepted from the client library. It has no profile yet, so the web app doesn't list it. |
| `pi_mock_sam_001`, `pi_mock_sam_002` | None. Paid to `sam@example.com` | Accepted under **Email profiles**, after you find that email |

Edit [`fixtures/localnet/transactions.json`](fixtures/localnet/transactions.json) and restart the localnet to add more.

## Mocked mailboxes

Anyone can create a profile for any email account. To claim one, enter the mailbox's access code. It stands in for real proof that you control the account.

| Email account | Access code |
| --- | --- |
| `alex@example.com` | `mock-alex` |
| `alex@work.example` | `mock-alex-work` |
| `hello@northwind.example` | `mock-northwind` |
| `sam@example.com` | `mock-sam` |

Edit [`fixtures/localnet/mailboxes.json`](fixtures/localnet/mailboxes.json) and restart the localnet to add more.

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
- **"The committed ABI matches the contract source" fails:** run `npm run contracts:build` and commit the updated file.
