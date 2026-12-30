import Arweave from 'arweave'
import type { ContentStore } from './types.ts'

type Wallet = Awaited<ReturnType<Arweave['wallets']['generate']>>

export class ArweaveStore implements ContentStore {
  readonly #arweave: Arweave
  readonly #wallet: Wallet

  constructor(arweave: Arweave, wallet: Wallet) {
    this.#arweave = arweave
    this.#wallet = wallet
  }

  /** Creates and funds a throwaway wallet. Only arlocal has the /mint route this needs. */
  static async forArlocal(url: string): Promise<ArweaveStore> {
    const { hostname, port, protocol } = new URL(url)
    const arweave = Arweave.init({ host: hostname, port, protocol: protocol.replace(':', '') })
    const wallet = await arweave.wallets.generate()
    const address = await arweave.wallets.jwkToAddress(wallet)
    const minted = await fetch(`${url}/mint/${address}/${arweave.ar.arToWinston('100')}`)
    if (!minted.ok) throw new Error(`arlocal could not fund the relay wallet: HTTP ${minted.status}`)
    return new ArweaveStore(arweave, wallet)
  }

  async store(content: Uint8Array): Promise<string> {
    const transaction = await this.#arweave.createTransaction({ data: content }, this.#wallet)
    transaction.addTag('Content-Type', 'application/json')
    transaction.addTag('App-Name', 'Opidex')
    await this.#arweave.transactions.sign(transaction, this.#wallet)
    const response = await this.#arweave.transactions.post(transaction)
    if (response.status !== 200) throw new Error(`Arweave rejected the upload: HTTP ${response.status}`)
    return transaction.id
  }
}
