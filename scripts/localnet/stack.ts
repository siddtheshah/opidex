import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { ArweaveStore, AttestorService, createAttestorServer, MockPaymentSource } from '@opidex/attestor'
import { compileOpidex } from '@opidex/contracts/compile'
import { entityIdFor, OpidexClient, type Deployment } from '@opidex/protocol'
import { createPublicClient, createWalletClient, http } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { startAnvil, startArlocal, type RunningNode } from './processes.ts'

const FIXTURES = fileURLToPath(new URL('../../fixtures/localnet/transactions.json', import.meta.url))

export interface Localnet {
  deployment: Deployment
  attestorUrl: string
  client: OpidexClient
  source: MockPaymentSource
  stop(): Promise<void>
}

export interface LocalnetOptions {
  rpcPort: number
  arweavePort: number
  attestorPort: number
  arweaveDirectory: string
}

/** Starts both chains and the attestor, deploys the contract, and opens a profile for the first two merchants. */
export async function startLocalnet(options: LocalnetOptions): Promise<Localnet> {
  const running: Pick<RunningNode, 'stop'>[] = []
  const stop = async () => {
    await Promise.all(running.splice(0).map((part) => part.stop()))
  }
  try {
    const track = async (starting: Promise<RunningNode>): Promise<RunningNode> => {
      const node = await starting
      running.push(node)
      return node
    }
    // allSettled, so a node that starts after the other fails is still tracked and stopped.
    const [anvilStart, arlocalStart] = await Promise.allSettled([
      track(startAnvil(options.rpcPort)),
      track(startArlocal(options.arweavePort, options.arweaveDirectory)),
    ])
    if (anvilStart.status === 'rejected') throw anvilStart.reason
    if (arlocalStart.status === 'rejected') throw arlocalStart.reason
    const anvil = anvilStart.value
    const arlocal = arlocalStart.value

    const publicClient = createPublicClient({ transport: http(anvil.url), pollingInterval: 100 })
    const wallet = createWalletClient({ transport: http(anvil.url) })
    const [deployer] = await wallet.getAddresses()
    if (!deployer) throw new Error('anvil returned no funded accounts')

    const signer = privateKeyToAccount(generatePrivateKey())
    const { abi, bytecode } = compileOpidex()
    const hash = await wallet.deployContract({ abi, bytecode, args: [signer.address], account: deployer, chain: null })
    const { contractAddress } = await publicClient.waitForTransactionReceipt({ hash })
    if (!contractAddress) throw new Error('Opidex deployment produced no contract address')

    const deployment: Deployment = {
      chainId: await publicClient.getChainId(),
      contract: contractAddress,
      rpcUrl: anvil.url,
      arweaveUrl: arlocal.url,
    }
    const source = await MockPaymentSource.fromFile(FIXTURES)
    const service = new AttestorService({
      signer,
      chainId: deployment.chainId,
      contract: contractAddress,
      source,
      store: await ArweaveStore.forArlocal(arlocal.url),
    })
    const server = createAttestorServer(service, deployment).listen(options.attestorPort, '127.0.0.1')
    await once(server, 'listening')
    running.push({
      stop: async () => {
        server.closeAllConnections()
        server.close()
        await once(server, 'close')
      },
    })
    const attestorUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    const client = await OpidexClient.connect(attestorUrl)
    for (const merchant of (await source.listMerchants()).slice(0, 2)) {
      await client.openEntity(deployer, entityIdFor(source.name, merchant.id))
    }
    return { deployment, attestorUrl, client, source, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')
  return port
}
