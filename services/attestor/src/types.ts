import type { ProofType } from '@opidex/protocol'

export interface Merchant {
  id: string
  name: string
}

export interface SourceTransaction {
  id: string
  merchantId: string
  /** Minor units, such as cents. */
  amount: number
  currency: string
  paidAt: string
  status: 'succeeded' | 'pending' | 'failed'
}

/** A verified origin of payments. The mock is the only one so far; Stripe receipts come next. */
export interface PaymentSource {
  /** Namespaces merchant and payment IDs, so two sources can never collide. */
  readonly name: string
  readonly proofType: ProofType
  listMerchants(): Promise<readonly Merchant[]>
  findTransaction(id: string): Promise<SourceTransaction | undefined>
}

export interface ContentStore {
  /** Stores bytes permanently and returns the Arweave transaction ID. */
  store(content: Uint8Array): Promise<string>
}
