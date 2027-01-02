import {
  AttestorError,
  attestationDomain,
  attestationTypes,
  encodeReviewDocument,
  entityIdFor,
  parseReviewDocument,
  recordDomain,
  roundAmount,
  ticketFromJson,
  ticketToJson,
  ticketTypes,
  type AttestedEntity,
  type ReviewDocument,
  type ReviewTicket,
  type SignedTicket,
} from '@opidex/protocol'
import { isHex, verifyTypedData, type Address, type Hex, type LocalAccount } from 'viem'
import type { ReportService } from './report-service.ts'
import { requireBytes32, requireObject } from './requests.ts'
import type { ContentStore, PaymentSource } from './types.ts'

export interface AttestorOptions {
  signer: LocalAccount
  chainId: number
  contract: Address
  /** See `environmentSalt`. Must match the contract's. */
  environment: Hex
  reports: ReportService
  source: PaymentSource
  store: ContentStore
}

/** Turns proof of payment into the right to review. It never decides which reviews are published. */
export class AttestorService {
  readonly #signer: LocalAccount
  readonly #domain: ReturnType<typeof attestationDomain>
  readonly #recordDomain: ReturnType<typeof recordDomain>
  readonly #reports: ReportService
  readonly #source: PaymentSource
  readonly #store: ContentStore

  constructor({ signer, chainId, contract, environment, reports, source, store }: AttestorOptions) {
    this.#signer = signer
    this.#domain = attestationDomain(chainId, contract)
    this.#recordDomain = recordDomain(environment)
    this.#reports = reports
    this.#source = source
    this.#store = store
  }

  /**
   * Signs the ticket of a payment for whoever names its ID and the email that paid. That alone is not enough to use it:
   * the contract also wants the report, and a profile that has proven control of the email.
   */
  async signTicket(input: unknown): Promise<SignedTicket> {
    const entityId = requireBytes32(requireObject(input).entityId, 'entityId')
    const { payment, reportId, ticketId, role } = await this.#reports.find(input)
    if (role !== 'payer') throw new AttestorError('NOT_THE_PAYER', 'Only whoever made this payment can review it')
    if (payment.payeeId !== entityId) throw new AttestorError('ENTITY_MISMATCH', 'This payment was made to someone else')

    const { payerId, payeeId, currency, proofType } = payment
    const ticket: ReviewTicket = {
      id: ticketId, reportId, payerId, payeeId, amount: roundAmount(payment.amount), currency, proofType,
    }
    const signature = await this.#signer.signTypedData({
      domain: this.#recordDomain,
      types: ticketTypes,
      primaryType: 'ReviewTicket',
      message: ticket,
    })
    return { ticket: ticketToJson(ticket), signature }
  }

  /** Vouches for a merchant's name, so nobody can open a misleading profile. */
  async attestEntity(input: unknown): Promise<AttestedEntity> {
    const entityId = requireBytes32(requireObject(input).entityId, 'entityId')
    const merchants = await this.#source.listMerchants()
    const merchant = merchants.find(({ id }) => entityIdFor(this.#source.name, id) === entityId)
    if (!merchant) throw new AttestorError('ENTITY_NOT_FOUND', 'No known business matches this profile')
    const signature = await this.#signer.signTypedData({
      domain: this.#domain,
      types: attestationTypes,
      primaryType: 'EntityProfile',
      message: { entityId, name: merchant.name },
    })
    return { entityId, name: merchant.name, signature }
  }

  /** Stores review text. A signed ticket is required, so storage funds are spent only on real payments. */
  async storeReview(input: unknown): Promise<{ arweaveTxId: string }> {
    const body = requireObject(input)
    const ticket = parseTicket(body.ticket)
    if (!isHex(body.signature)) throw new AttestorError('INVALID_REQUEST', 'signature must be hex')
    let document: ReviewDocument
    try {
      document = parseReviewDocument(body.document)
    } catch (error) {
      throw new AttestorError('INVALID_REQUEST', (error as Error).message)
    }

    const signed = await verifyTypedData({
      address: this.#signer.address,
      domain: this.#recordDomain,
      types: ticketTypes,
      primaryType: 'ReviewTicket',
      message: ticket,
      signature: body.signature,
    }).catch(() => false) // It throws on signatures and field values that cannot be encoded.
    if (!signed) throw new AttestorError('INVALID_ATTESTATION', 'The review ticket is not valid')
    if (document.entityId !== ticket.payeeId || document.ticketId !== ticket.id) {
      throw new AttestorError('INVALID_REQUEST', 'The review does not match its ticket')
    }
    return { arweaveTxId: await this.#store.store(encodeReviewDocument(document)) }
  }
}

function parseTicket(value: unknown): ReviewTicket {
  const { id, reportId, payerId, payeeId, amount, currency, proofType } = requireObject(value)
  if (!isHex(currency) || typeof proofType !== 'number' || typeof amount !== 'string' || !/^\d{1,39}$/.test(amount)) {
    throw new AttestorError('INVALID_REQUEST', 'ticket is malformed')
  }
  return ticketFromJson({
    id: requireBytes32(id, 'ticket.id'),
    reportId: requireBytes32(reportId, 'ticket.reportId'),
    payerId: requireBytes32(payerId, 'ticket.payerId'),
    payeeId: requireBytes32(payeeId, 'ticket.payeeId'),
    amount,
    currency,
    proofType: proofType as ReviewTicket['proofType'],
  })
}
