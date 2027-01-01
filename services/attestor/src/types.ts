import type { EmailClaim, ProofType, SealedReport } from '@opidex/protocol'
import type { Hex } from 'viem'

export interface Merchant {
  id: string
  name: string
}

/** Names its payee either as a merchant that the source knows, or only by email. */
export type SourceTransaction = TransactionDetails &
  ({ merchantId: string; payeeEmail?: undefined } | { payeeEmail: string; merchantId?: undefined })

interface TransactionDetails {
  id: string
  payerEmail: string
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

/** Sends email profile transactions, so the people behind them do not appear as senders. */
export interface EmailProfileRelay {
  /** Succeeds without a transaction if the profile already exists. */
  open(emailId: Hex, signature: Hex): Promise<void>
  claim(claim: EmailClaim, signature: Hex, proof: Hex): Promise<void>
  release(emailId: Hex, ownerHash: Hex, releaseKey: Hex): Promise<void>
}

/** Sends reports, so the side that reported a payment does not appear as the sender. */
export interface ReportRelay {
  /** Succeeds without a transaction if the payment is already reported. */
  report(report: SealedReport, signature: Hex): Promise<void>
}
