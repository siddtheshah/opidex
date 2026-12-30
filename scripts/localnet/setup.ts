import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startLocalnet } from './stack.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

function port(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback)
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${name} must be a port number`)
  return value
}

const localnet = await startLocalnet({
  rpcPort: port('OPIDEX_RPC_PORT', 8545),
  arweavePort: port('OPIDEX_ARWEAVE_PORT', 1984),
  attestorPort: port('OPIDEX_ATTESTOR_PORT', 8788),
  arweaveDirectory: resolve(ROOT, process.env.OPIDEX_LOCALNET_DIR || '.localnet', 'arweave'),
})

const fixtures = JSON.parse(
  await readFile(new URL('../../fixtures/localnet/transactions.json', import.meta.url), 'utf8'),
) as { transactions: { id: string; merchantId: string; status: string }[] }

console.log(`Opidex localnet is ready.

  Contract   ${localnet.deployment.contract}
  Ethereum   ${localnet.deployment.rpcUrl} (chain ${localnet.deployment.chainId})
  Arweave    ${localnet.deployment.arweaveUrl}
  Attestor   ${localnet.attestorUrl}

Mocked transactions:
${fixtures.transactions.map((t) => `  ${t.id.padEnd(28)} ${t.merchantId.padEnd(22)} ${t.status}`).join('\n')}

Run "npm run dev" in another terminal. Press Ctrl+C here to stop.`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await localnet.stop()
    process.exit(0)
  })
}
