import { AttestorError, encodeCurrency, entityIdFor, normalizeEmail, paymentKeyFor, type Payment } from '@opidex/protocol'
import type { Hex } from 'viem'
import type { EmailHasher } from './email-hasher.ts'
import type { PaymentSource, SourceTransaction } from './types.ts'

/** What a signed record says about a payment, whoever took part. */
export type PaymentFacts = Pick<Payment, 'paymentKey' | 'amount' | 'currency' | 'paidAt' | 'proofType'>

export const transactionNotFound = () =>
  new AttestorError('TRANSACTION_NOT_FOUND', 'No payment matches this transaction ID')

export function requireTransactionId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AttestorError('INVALID_REQUEST', 'transactionId is required')
  }
  return value.trim()
}

/** Refuses payments that are not completed. */
export function requireSettled({ status }: SourceTransaction): void {
  if (status !== 'succeeded') throw new AttestorError('TRANSACTION_NOT_SETTLED', 'This payment has not been completed')
}

/** The profile that a payment went to, whether or not it exists yet. */
export const payeeIdOf = (source: PaymentSource, transaction: SourceTransaction, emailId: EmailHasher): Hex =>
  transaction.payeeEmail === undefined
    ? entityIdFor(source.name, transaction.merchantId)
    : emailId(normalizeEmail(transaction.payeeEmail))

export function paymentFacts(source: PaymentSource, transaction: SourceTransaction): PaymentFacts {
  const paidAt = Date.parse(transaction.paidAt)
  // This is a fault in the source, not the request. The message reaches the log, so it must not name the transaction.
  if (Number.isNaN(paidAt) || !Number.isSafeInteger(transaction.amount) || transaction.amount <= 0) {
    throw new Error(`Payment source "${source.name}" returned an invalid date or amount`)
  }
  return {
    paymentKey: paymentKeyFor(source.name, transaction.id),
    amount: BigInt(transaction.amount),
    currency: encodeCurrency(transaction.currency),
    paidAt: BigInt(Math.floor(paidAt / 1000)),
    proofType: source.proofType,
  }
}
