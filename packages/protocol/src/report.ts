import { concat, decodeAbiParameters, encodeAbiParameters, hexToBytes, keccak256, sha256, size, toHex, type Hex } from 'viem'
import { ProofType } from './attestation.ts'
import { normalizeEmail } from './email.ts'

/** What one payment says about its two sides. Only they can read it. */
export interface ReportedPayment {
  paymentKey: Hex
  payerId: Hex
  payeeId: Hex
  /** Minor units, such as cents. */
  amount: bigint
  currency: Hex
  paidAt: bigint
  proofType: ProofType
}

/** A side of a payment, named the way its own evidence names it. */
export type ReportParty = { email: string; merchantId?: undefined } | { merchantId: string; email?: undefined }

export type ReportRole = 'payer' | 'payee'

/** What everyone can see: that some payment was reported, and that its reviews close at `deadlineWeek * 7 days` after 1970. */
export interface SealedReport {
  reportId: Hex
  deadlineWeek: number
  mocked: boolean
  sealedReport: Hex
}

/** Every sealed report has this length, so its size says nothing. The contract checks it. */
export const SEALED_REPORT_BYTES = 336

const WEEK_SECONDS = 7n * 24n * 60n * 60n
const REVIEW_PERIOD_SECONDS = 60n * 24n * 60n * 60n
const SLOT_BYTES = 48
const ROLES: readonly ReportRole[] = ['payer', 'payee']
const LABEL = 'opidex-report/1'

const paymentParameters = [
  { name: 'paymentKey', type: 'bytes32' },
  { name: 'payerId', type: 'bytes32' },
  { name: 'payeeId', type: 'bytes32' },
  { name: 'amount', type: 'uint128' },
  { name: 'currency', type: 'bytes3' },
  { name: 'paidAt', type: 'uint64' },
  { name: 'proofType', type: 'uint8' },
] as const

export const reportTypes = {
  TransactionReport: [
    { name: 'reportId', type: 'bytes32' },
    { name: 'deadlineWeek', type: 'uint32' },
    { name: 'mocked', type: 'bool' },
    { name: 'sealedReport', type: 'bytes' },
  ],
} as const

/** Keeps records of one environment invalid in every other one. Unlike a chain ID, all chains of an environment share it. */
export const environmentSalt = (environment: string): Hex => keccak256(toHex(`opidex:environment:${environment}`))

/** Names no chain and no contract, so the same signed record can be replayed on every chain. */
export const recordDomain = (salt: Hex) => ({ name: 'Opidex', version: '1', salt }) as const

/** Reviews close 60 days after the payment, rounded up to the end of that week. Weeks are counted from 1970. */
export const deadlineWeekFor = (paidAt: bigint): number =>
  Number((paidAt + REVIEW_PERIOD_SECONDS + WEEK_SECONDS - 1n) / WEEK_SECONDS)

/** The moment a deadline week ends, in Unix seconds. */
export const deadlineOf = (week: number): number => week * Number(WEEK_SECONDS)

/**
 * The start of the week in which a payment with this deadline was made, in Unix seconds. Weeks run from Sunday to Sunday.
 * Everyone can work it out from the report, so a review shows this one and no other week, which would narrow it down.
 */
export const paidWeekOf = (week: number): number => deadlineOf(week - 1) - Number(REVIEW_PERIOD_SECONDS)

export const encodeReportedPayment = (payment: ReportedPayment): Hex =>
  encodeAbiParameters(paymentParameters, [
    payment.paymentKey,
    payment.payerId,
    payment.payeeId,
    payment.amount,
    payment.currency,
    payment.paidAt,
    payment.proofType,
  ])

/**
 * Seals a payment so that only its two sides can read it.
 *
 * `secret` must be unpredictable, and different for every different payment record. The encryption has no random part,
 * so the same input always gives the same report. That is what makes a second report of one payment count once.
 */
export async function sealReport(
  payment: ReportedPayment,
  secret: Hex,
  paymentId: string,
  parties: Record<ReportRole, ReportParty>,
): Promise<SealedReport> {
  const plain = encodeReportedPayment(payment)
  const reportId = reportIdFor(plain, secret)
  const content = await crypt('encrypt', await contentKey(secret), plain)
  const slots = await Promise.all(
    ROLES.map(async (role) => crypt('encrypt', await slotKey(reportId, paymentId, parties[role]), secret)),
  )
  return {
    reportId,
    deadlineWeek: deadlineWeekFor(payment.paidAt),
    mocked: payment.proofType === ProofType.MockTransaction,
    sealedReport: concat([...slots, content]),
  }
}

/**
 * Opens a report with the payment ID and one side's own email or merchant ID. Returns null if the report is about
 * another payment or other people. Throws if it opens, but what is public about it does not match its content.
 */
export async function openReport(
  report: SealedReport,
  paymentId: string,
  party: ReportParty,
): Promise<(ReportedPayment & { role: ReportRole }) | null> {
  if (size(report.sealedReport) !== SEALED_REPORT_BYTES) throw new Error('This report has the wrong length')
  const sealed = hexToBytes(report.sealedReport)
  const key = await slotKey(report.reportId, paymentId, party)
  for (const [index, role] of ROLES.entries()) {
    const slot = toHex(sealed.slice(index * SLOT_BYTES, (index + 1) * SLOT_BYTES))
    const secret = await crypt('decrypt', key, slot).catch(ignoreWrongKey)
    if (!secret) continue
    const plain = await crypt('decrypt', await contentKey(secret), toHex(sealed.slice(ROLES.length * SLOT_BYTES)))
    const [paymentKey, payerId, payeeId, amount, currency, paidAt, proofType] = decodeAbiParameters(paymentParameters, plain)
    const payment = { paymentKey, payerId, payeeId, amount, currency, paidAt, proofType: proofType as ProofType }
    if (
      reportIdFor(plain, secret) !== report.reportId ||
      deadlineWeekFor(paidAt) !== report.deadlineWeek ||
      (proofType === ProofType.MockTransaction) !== report.mocked
    ) {
      throw new Error('The public part of this report does not match its content')
    }
    return { ...payment, role }
  }
  return null
}

/** Fixes the content without showing it. The secret stops anyone from testing guesses against it. */
export const reportIdFor = (plain: Hex, secret: Hex): Hex => sha256(concat([plain, secret]))

const contentKey = (secret: Hex) => deriveKey(secret, '0x', `${LABEL}:content`)

/** Needs both the payment ID and the name of the party, so a leaked payment ID alone opens nothing. */
function slotKey(reportId: Hex, paymentId: string, party: ReportParty): Promise<CryptoKey> {
  if (!paymentId) throw new Error('A report needs a payment ID')
  const name = party.email === undefined ? `merchant:${party.merchantId}` : `email:${normalizeEmail(party.email)}`
  return deriveKey(toHex(paymentId), reportId, `${LABEL}:${name}`)
}

async function deriveKey(input: Hex, salt: Hex, info: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', bytes(input), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: bytes(salt), info: new TextEncoder().encode(info) },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** Each key encrypts one message only, ever, so a fixed nonce is safe. */
async function crypt(direction: 'encrypt' | 'decrypt', key: CryptoKey, data: Hex): Promise<Hex> {
  const result = await crypto.subtle[direction]({ name: 'AES-GCM', iv: new Uint8Array(12) }, key, bytes(data))
  return toHex(new Uint8Array(result))
}

/** AES-GCM reports a wrong key this way. Anything else is a fault. */
function ignoreWrongKey(error: unknown): null {
  if (error instanceof DOMException && error.name === 'OperationError') return null
  throw error
}

const bytes = (hex: Hex) => new Uint8Array(hexToBytes(hex))
