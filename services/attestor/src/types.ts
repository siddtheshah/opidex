import type { EmailProofType, ProofType } from '@opidex/protocol'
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

/** A way to check that someone controls an email account. The mock is the only one so far; signed messages come next. */
export interface MailboxVerifier {
  readonly proofType: EmailProofType
  /**
   * `email` is normalized, so evidence for a tagged email must not pass: some providers give "a+b" to another person.
   * `claim` is the commitment being claimed. Real evidence must name it, so nobody can reuse a proof for their own claim.
   */
  verify(email: string, claim: Hex, evidence: unknown): Promise<boolean>
}

export interface SignedEmailClaim {
  emailId: Hex
  commitment: Hex
  claimNumber: bigint
  proofType: EmailProofType
  expiresAt: bigint
}

/** Sends email profile transactions, so the people behind them do not appear as senders. */
export interface EmailProfileRelay {
  /** Succeeds without a transaction if the profile already exists. */
  open(emailId: Hex, signature: Hex): Promise<void>
  claim(claim: SignedEmailClaim, signature: Hex): Promise<void>
  release(emailId: Hex, ownerHash: Hex, releaseKey: Hex): Promise<void>
}
