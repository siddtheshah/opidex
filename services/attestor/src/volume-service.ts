import {
  AttestorError,
  attestationDomain,
  attestationTypes,
  decodeCurrency,
  roundAmount,
  SCORE_UNITS,
  type SignedVolumeJson,
  type VolumeStatement,
} from '@opidex/protocol'
import type { Address, Hex, LocalAccount } from 'viem'
import type { ReportService } from './report-service.ts'
import { requireEmail, requireObject } from './requests.ts'

/** Short, because the price of the chain's own currency changes. */
const STATEMENT_LIFETIME_S = 60 * 60
const MAX_TRANSACTIONS = 500

export interface VolumeServiceOptions {
  signer: LocalAccount
  chainId: number
  contract: Address
  reports: ReportService
  /** For each accepted currency, the price of one minor unit in wei. */
  weiPerUnit: Readonly<Record<string, bigint>>
}

/** Adds up sales that a seller can name, so that the contract can count them for a fee. */
export class VolumeService {
  readonly #signer: LocalAccount
  readonly #domain: ReturnType<typeof attestationDomain>
  readonly #reports: ReportService
  readonly #weiPerUnit: ReadonlyMap<string, bigint>

  constructor({ signer, chainId, contract, reports, weiPerUnit }: VolumeServiceOptions) {
    this.#signer = signer
    this.#domain = attestationDomain(chainId, contract)
    this.#reports = reports
    this.#weiPerUnit = new Map(Object.entries(weiPerUnit))
    // Otherwise sellers could pay for sales that the page cannot score.
    for (const currency of this.#weiPerUnit.keys()) {
      if (!Object.hasOwn(SCORE_UNITS, currency)) throw new Error(`The score has no unit for sales in ${currency}`)
    }
  }

  /**
   * Signs one total for each currency of the named payments to an email, after reporting each payment. Whoever asks has
   * to know the payments, so this tells nobody else what a seller earns. Every payment counts once per statement, and the
   * contract keeps only the highest one.
   */
  async attest(input: unknown): Promise<SignedVolumeJson[]> {
    const { email: requested, transactionIds } = requireObject(input)
    const email = requireEmail(requested)
    if (!Array.isArray(transactionIds) || transactionIds.length === 0 || transactionIds.length > MAX_TRANSACTIONS) {
      throw new AttestorError('INVALID_REQUEST', `transactionIds must list 1 to ${MAX_TRANSACTIONS} payments`)
    }
    // All checks come first, so a refused request reports nothing.
    const sales = new Map<Hex, { transactionId: unknown; currency: Hex; amount: bigint }>()
    const shared = new Map<Hex, Pick<VolumeStatement, 'emailId' | 'proofType'>>()
    for (const transactionId of transactionIds) {
      const { payment, role } = await this.#reports.find({ transactionId, email })
      if (role !== 'payee') throw new AttestorError('NOT_THE_PAYEE', 'Only payments that this email received count as its sales')
      const { payeeId: emailId, currency, proofType, paymentKey, amount } = payment
      if (!this.#weiPerUnit.has(decodeCurrency(currency))) {
        throw new AttestorError('CURRENCY_NOT_SUPPORTED', `Sales in ${decodeCurrency(currency)} cannot be counted yet`)
      }
      sales.set(paymentKey, { transactionId, currency, amount: roundAmount(amount) })
      shared.set(currency, { emailId, proofType })
    }
    for (const { transactionId } of sales.values()) await this.#reports.report({ transactionId, email })

    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + STATEMENT_LIFETIME_S)
    return Promise.all(
      [...shared].map(async ([currency, details]) => {
        const amount = [...sales.values()].reduce((sum, sale) => (sale.currency === currency ? sum + sale.amount : sum), 0n)
        const weiPerUnit = this.#weiPerUnit.get(decodeCurrency(currency))!
        const message: VolumeStatement = { ...details, currency, amount, weiPerUnit, expiresAt }
        const signature = await this.#signer.signTypedData({
          domain: this.#domain, types: attestationTypes, primaryType: 'VolumeStatement', message,
        })
        return { ...message, amount: `${amount}`, weiPerUnit: `${weiPerUnit}`, expiresAt: `${expiresAt}`, signature }
      }),
    )
  }
}
