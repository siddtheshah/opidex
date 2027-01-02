import { createHmac } from 'node:crypto'
import {
  AttestorError,
  encodeReportedPayment,
  normalizeEmail,
  recordDomain,
  reportIdFor,
  reportTypes,
  sealReport,
  type ReportedPayment,
  type ReportParty,
  type ReportRole,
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
  /** A 32-byte secret. With another key, the same payment would get a second report and a second ticket. */
  reportKey: Uint8Array
  source: PaymentSource
  relay: ReportRelay
}

/** A payment as its source describes it now. */
export interface FoundPayment {
  transaction: SourceTransaction
  payment: ReportedPayment
  secret: Hex
  reportId: Hex
  /** Names the payer's right to review this payment. Unlike the report ID, it stays the same if details are corrected. */
  ticketId: Hex
  /** The side that asked. */
  role: ReportRole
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

  /** Finds a completed payment for one of its sides. */
  async find(input: unknown): Promise<FoundPayment> {
    const body = requireObject(input)
    const transactionId = requireTransactionId(body.transactionId)
    const party = requireParty(body)

    const transaction = await this.#source.findTransaction(transactionId)
    const role = transaction && roleOf(transaction, party)
    // Outsiders get the same answer as for an unknown ID, so this service does not show who took part in a payment.
    if (!transaction || !role) throw transactionNotFound()
    requireSettled(transaction)

    const payment: ReportedPayment = {
      ...paymentFacts(this.#source, transaction),
      payerId: this.#emailId(normalizeEmail(transaction.payerEmail)),
      payeeId: payeeIdOf(this.#source, transaction, this.#emailId),
    }
    if (payment.payerId === payment.payeeId) {
      throw new AttestorError('SELF_PAYMENT', 'A payment to yourself cannot be reported or reviewed')
    }
    const plain = encodeReportedPayment(payment)
    const secret = this.#mac(hexToBytes(plain))
    const ticketId = this.#mac(`opidex:ticket:payer:${payment.paymentKey}`)
    return { transaction, payment, secret, reportId: reportIdFor(plain, secret), ticketId, role }
  }

  /** Says which report describes a payment as it is now, whether or not it is on-chain. Needed after a correction. */
  async currentReport(input: unknown): Promise<{ reportId: Hex }> {
    const { reportId } = await this.find(input)
    return { reportId }
  }

  /** Reports a payment for one of its sides. It succeeds without any effect if the other side already has. */
  async report(input: unknown): Promise<{ reportId: Hex }> {
    const { transaction, payment, secret } = await this.find(input)
    const payee: ReportParty =
      transaction.payeeEmail === undefined ? { merchantId: transaction.merchantId } : { email: transaction.payeeEmail }
    const report = await sealReport(payment, secret, transaction.id, {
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

  /** A report's secret covers every detail, so a corrected payment never reuses an encryption key. */
  #mac(data: Uint8Array | string): Hex {
    return `0x${createHmac('sha256', this.#reportKey).update(data).digest('hex')}`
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

function roleOf({ payerEmail, payeeEmail, merchantId }: SourceTransaction, party: ReportParty): ReportRole | null {
  if (party.email === undefined) return party.merchantId === merchantId ? 'payee' : null
  if (normalizeEmail(payerEmail) === party.email) return 'payer'
  return payeeEmail !== undefined && normalizeEmail(payeeEmail) === party.email ? 'payee' : null
}
