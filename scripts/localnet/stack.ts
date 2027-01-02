import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import {
  ArweaveStore,
  AttestorService,
  ChainRelay,
  createEmailHasher,
  createAttestorServer,
  EmailProfileService,
  MockPaymentSource,
  ReportService,
  VolumeService,
  type Merchant,
  type SourceTransaction,
} from '@opidex/attestor'
import { compileOpidex, deployEmailVerifier, type CompiledContract } from '@opidex/contracts/compile'
import { keyRegistryRoot } from '@opidex/email-proof'
import { entityIdFor, environmentSalt, OpidexClient, type Deployment, type SigningKey } from '@opidex/protocol'
import { createPublicClient, createWalletClient, http } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createMailServer, LocalMail, type Mailbox } from './mail.ts'
import { startAnvil, startArlocal, type RunningNode } from './processes.ts'

const FIXTURES = new URL('../../fixtures/localnet/transactions.json', import.meta.url)
/** A placeholder of 5%, in hundredths of a percent. The real rate is not decided. */
const VOLUME_FEE_BPS = 500
/** Made-up prices of one cent, as if 1 ETH cost $2,500. */
const WEI_PER_UNIT = { USD: 4_000_000_000_000n, EUR: 4_400_000_000_000n }
const MAILBOXES = new URL('../../fixtures/localnet/mailboxes.json', import.meta.url)

export interface Localnet {
  deployment: Deployment
  attestorUrl: string
  mail: LocalMail
  mailUrl: string
  client: OpidexClient
  transactions: SourceTransaction[]
  mailboxes: Mailbox[]
  stop(): Promise<void>
}

export interface LocalnetOptions {
  rpcPort: number
  arweavePort: number
  attestorPort: number
  mailPort: number
  /** Wiped on start, so localnets that run at the same time need different directories. */
  arweaveDirectory: string
  /** Keys of real mail providers, trusted next to those of the localnet mail server. */
  signingKeys?: readonly SigningKey[]
  /** Mocked payments besides those in the fixtures. */
  transactions?: readonly SourceTransaction[]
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
    const addresses = await wallet.getAddresses()
    const deployer = addresses[0]
    // Separate from the deployer and the addresses that the web app offers.
    const relayAddress = addresses[9]
    if (!deployer || !relayAddress) throw new Error('anvil returned too few funded addresses')

    const signer = privateKeyToAccount(generatePrivateKey())
    const deploy = async (contract: CompiledContract, args: unknown[] = []) => {
      const hash = await wallet.deployContract({ ...contract, args, account: deployer, chain: null })
      const { contractAddress } = await publicClient.waitForTransactionReceipt({ hash })
      if (!contractAddress) throw new Error('A deployment produced no contract address')
      return contractAddress
    }
    const environment = environmentSalt('localnet')
    const mailboxes = JSON.parse(await readFile(MAILBOXES, 'utf8')) as Mailbox[]
    const mail = await LocalMail.start(mailboxes)
    const signingKeys = [...mail.signingKeys, ...(options.signingKeys ?? [])]
    const [emailVerifier, keyRoot] = await Promise.all([deployEmailVerifier(deploy), keyRegistryRoot(signingKeys)])
    const contractAddress = await deploy(compileOpidex(), [signer.address, emailVerifier, keyRoot, environment, VOLUME_FEE_BPS])

    const deployment: Deployment = {
      chainId: await publicClient.getChainId(),
      contract: contractAddress,
      rpcUrl: anvil.url,
      arweaveUrl: arlocal.url,
      signingKeys,
    }
    const { merchants, transactions: fixtures } = JSON.parse(await readFile(FIXTURES, 'utf8')) as {
      merchants: Merchant[]
      transactions: (SourceTransaction & { paidDaysAgo: number })[]
    }
    const transactions: SourceTransaction[] = fixtures.map(({ paidDaysAgo, ...details }) => ({
      ...details, paidAt: daysAgo(paidDaysAgo),
    }))
    transactions.push(...(options.transactions ?? []))
    const source = new MockPaymentSource(merchants, transactions)
    // Like the attestor key, this lasts only as long as the local chain it belongs to.
    const emailId = createEmailHasher(randomBytes(32))
    const relay = new ChainRelay(anvil.url, contractAddress, relayAddress)
    const reports = new ReportService({
      signer, environment, emailId, reportKey: randomBytes(32), source, relay,
    })
    const service = new AttestorService({
      signer,
      chainId: deployment.chainId,
      contract: contractAddress,
      environment,
      reports,
      source,
      store: await ArweaveStore.forArlocal(arlocal.url),
    })
    const volume = new VolumeService({
      signer, chainId: deployment.chainId, contract: contractAddress, reports, weiPerUnit: WEI_PER_UNIT,
    })
    const emails = new EmailProfileService({
      signer,
      chainId: deployment.chainId,
      contract: contractAddress,
      emailId,
      relay,
    })
    const listen = async (server: Server, port: number) => {
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
      running.push({
        stop: async () => {
          server.closeAllConnections()
          server.close()
          await once(server, 'close')
        },
      })
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    }
    const mailUrl = await listen(createMailServer(mail), options.mailPort)
    const attestorUrl = await listen(createAttestorServer(service, emails, reports, volume, deployment), options.attestorPort)

    const client = await OpidexClient.connect(attestorUrl)
    for (const merchant of merchants.slice(0, 2)) {
      await client.openEntity(deployer, entityIdFor(source.name, merchant.id))
    }
    return { deployment, attestorUrl, mail, mailUrl, client, transactions, mailboxes, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

/** Reviews close about two months after a payment, so mocked payments need dates that move along. */
export const daysAgo = (days: number): string => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')
  return port
}
