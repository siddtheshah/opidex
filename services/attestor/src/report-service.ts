import { createHmac } from 'node:crypto'
import {
  AttestorError,
  encodeReportedPayment,
  normalizeEmail,
  recordDomain,
  reportTypes,
  sealReport,
  type ReportedPayment,
  type ReportParty,
} from '@opidex/protocol'
import { hexToBytes, type Hex, type LocalAccount } from 'viem'
import type { EmailHasher } from './email-hasher.ts'
import { payeeIdOf, paymentFacts, requireSettled, requireTransactionId, transactionNotFound } from './payments.ts'
import { requireEmail, requireObject } from './requests.ts'
import type { PaymentSource, ReportRelay, SourceTransaction } from './types.ts'

export interface ReportServiceOptions {
  signer: LocalAccount
  /** See `environmentSalt`. Must match the contract's. */
  environment: Hex
  emailId: EmailHasher
  /** A 32-byte secret. With another key, the same payment would get a second report. */
  reportKey: Uint8Array
  source: PaymentSource
  relay: ReportRelay
}

/** Records payments on-chain for either side, encrypted so that only the two sides can read them. */
export class ReportService {
  readonly #signer: LocalAccount
  readonly #domain: ReturnType<typeof recordDomain>
  readonly #emailId: EmailHasher
  readonly #reportKey: Uint8Array
  readonly #source: PaymentSource
  readonly #relay: ReportRelay

  constructor({ signer, environment, emailId, reportKey, source, relay }: ReportServiceOptions) {
    if (reportKey.length !== 32) throw new Error('The report key must be 32 bytes')
    this.#signer = signer
    this.#domain = recordDomain(environment)
    this.#emailId = emailId
    this.#reportKey = reportKey
    this.#source = source
    this.#relay = relay
  }

  /** Reports a payment for one of its sides. It succeeds without any effect if the other side already has. */
  async report(input: unknown): Promise<{ reportId: Hex }> {
    const body = requireObject(input)
    const transactionId = requireTransactionId(body.transactionId)
    const party = requireParty(body)

    const transaction = await this.#source.findTransaction(transactionId)
    // Outsiders get the same answer as for an unknown ID, so this endpoint does not show who took part in a payment.
    if (!transaction || !tookPart(transaction, party)) throw transactionNotFound()
    requireSettled(transaction)

    const payment: ReportedPayment = {
      ...paymentFacts(this.#source, transaction),
      payerId: this.#emailId(normalizeEmail(transaction.payerEmail)),
      payeeId: payeeIdOf(this.#source, transaction, this.#emailId),
    }
    if (payment.payerId === payment.payeeId) {
      throw new AttestorError('SELF_PAYMENT', 'A payment to yourself cannot be reported')
    }
    const payee: ReportParty =
      transaction.payeeEmail === undefined ? { merchantId: transaction.merchantId } : { email: transaction.payeeEmail }
    const report = await sealReport(payment, this.#secretFor(payment), transaction.id, {
      payer: { email: transaction.payerEmail },
      payee,
    })
    const signature = await this.#signer.signTypedData({
      domain: this.#domain,
      types: reportTypes,
      primaryType: 'TransactionReport',
      message: report,
    })
    await this.#relay.report(report, signature)
    return { reportId: report.reportId }
  }

  /** Depends on every detail, so a corrected payment never reuses an encryption key. */
  #secretFor(payment: ReportedPayment): Hex {
    const details = hexToBytes(encodeReportedPayment(payment))
    return `0x${createHmac('sha256', this.#reportKey).update(details).digest('hex')}`
  }
}

function requireParty({ email, merchantId }: Record<string, unknown>): ReportParty {
  if ((email === undefined) === (merchantId === undefined)) {
    throw new AttestorError('INVALID_REQUEST', 'Name your side by either email or merchantId')
  }
  if (merchantId === undefined) return { email: requireEmail(email) }
  if (typeof merchantId !== 'string' || !merchantId) throw new AttestorError('INVALID_REQUEST', 'merchantId is required')
  return { merchantId }
}

function tookPart({ payerEmail, payeeEmail, merchantId }: SourceTransaction, party: ReportParty): boolean {
  if (party.email === undefined) return party.merchantId === merchantId
  return [payerEmail, payeeEmail].some((email) => email !== undefined && normalizeEmail(email) === party.email)
}
