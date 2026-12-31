import { fileURLToPath } from 'node:url'
import { startLocalnet } from './stack.ts'

function port(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback)
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${name} must be a port number`)
  return value
}

// Installed before startup, so an early signal still runs the exit hooks that stop both nodes.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit(0))

const arweavePort = port('OPIDEX_ARWEAVE_PORT', 1984)
const localnet = await startLocalnet({
  rpcPort: port('OPIDEX_RPC_PORT', 8545),
  arweavePort,
  attestorPort: port('OPIDEX_ATTESTOR_PORT', 8788),
  // One directory per port, so starting a second localnet cannot wipe the first one's reviews.
  arweaveDirectory: fileURLToPath(new URL(`../../.localnet/arweave-${arweavePort}`, import.meta.url)),
})

console.log(`Opidex localnet is ready.

  Contract   ${localnet.deployment.contract}
  Ethereum   ${localnet.deployment.rpcUrl} (chain ${localnet.deployment.chainId})
  Arweave    ${localnet.deployment.arweaveUrl}
  Attestor   ${localnet.attestorUrl}

Mocked transactions:
${localnet.transactions.map((t) => `  ${t.id.padEnd(28)} ${(t.merchantId ?? t.payeeEmail).padEnd(22)} ${t.status}`).join('\n')}

Mocked mailboxes and their access codes:
${localnet.mailboxes.map((m) => `  ${m.email.padEnd(28)} ${m.accessCode}`).join('\n')}

Run "npm run dev" in another terminal. Press Ctrl+C here to stop.`)
