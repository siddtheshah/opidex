import { normalizeEmail, ProofType } from '@opidex/protocol'
import type { Merchant, PaymentSource, SourceTransaction } from './types.ts'

/** Serves fixture transactions. Reviews it backs are labeled as mocked on-chain. */
export class MockPaymentSource implements PaymentSource {
  readonly name = 'mock'
  readonly proofType = ProofType.MockTransaction
  readonly #merchants: readonly Merchant[]
  readonly #transactions: ReadonlyMap<string, SourceTransaction>

  constructor(merchants: readonly Merchant[], transactions: readonly SourceTransaction[]) {
    const merchantIds = new Set(merchants.map((merchant) => merchant.id))
    for (const { id, merchantId, payeeEmail, payerEmail } of transactions) {
      if ((merchantId === undefined) === (payeeEmail === undefined)) {
        throw new Error(`Transaction ${id} must name either a merchant or a payee email`)
      }
      normalizeEmail(payerEmail)
      if (payeeEmail !== undefined) normalizeEmail(payeeEmail)
      else if (!merchantIds.has(merchantId)) throw new Error(`Transaction ${id} names unknown merchant ${merchantId}`)
    }
    this.#merchants = merchants
    this.#transactions = new Map(transactions.map((transaction) => [transaction.id, transaction]))
    if (this.#transactions.size !== transactions.length) throw new Error('Duplicate transaction ID in fixtures')
  }

  async listMerchants(): Promise<readonly Merchant[]> {
    return this.#merchants
  }

  async findTransaction(id: string): Promise<SourceTransaction | undefined> {
    return this.#transactions.get(id)
  }
}
