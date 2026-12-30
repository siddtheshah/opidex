import { readFile } from 'node:fs/promises'
import { ProofType } from '@opidex/protocol'
import type { Merchant, PaymentSource, SourceTransaction } from './types.ts'

/** Serves transactions from a fixture file. Reviews it backs are labeled as mocked on-chain. */
export class MockPaymentSource implements PaymentSource {
  readonly name = 'mock'
  readonly proofType = ProofType.MockTransaction
  readonly #merchants: readonly Merchant[]
  readonly #transactions: ReadonlyMap<string, SourceTransaction>

  constructor(merchants: readonly Merchant[], transactions: readonly SourceTransaction[]) {
    const merchantIds = new Set(merchants.map((merchant) => merchant.id))
    for (const { id, merchantId } of transactions) {
      if (!merchantIds.has(merchantId)) throw new Error(`Transaction ${id} names unknown merchant ${merchantId}`)
    }
    this.#merchants = merchants
    this.#transactions = new Map(transactions.map((transaction) => [transaction.id, transaction]))
    if (this.#transactions.size !== transactions.length) throw new Error('Duplicate transaction ID in fixtures')
  }

  static async fromFile(path: string): Promise<MockPaymentSource> {
    const { merchants, transactions } = JSON.parse(await readFile(path, 'utf8')) as {
      merchants: Merchant[]
      transactions: SourceTransaction[]
    }
    return new MockPaymentSource(merchants, transactions)
  }

  async listMerchants(): Promise<readonly Merchant[]> {
    return this.#merchants
  }

  async findTransaction(id: string): Promise<SourceTransaction | undefined> {
    return this.#transactions.get(id)
  }
}
