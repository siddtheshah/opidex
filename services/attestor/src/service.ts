import {
  AttestorError,
  attestationDomain,
  attestationTypes,
  encodeCurrency,
  encodeReviewDocument,
  entityIdFor,
  normalizeEmail,
  parseReviewDocument,
  paymentFromJson,
  paymentKeyFor,
  paymentToJson,
  type AttestedEntity,
  type AttestedPayment,
  type Payment,
  type ReviewDocument,
} from '@opidex/protocol'
import { getAddress, isAddress, isHex, verifyTypedData, type Address, type LocalAccount } from 'viem'
import type { EmailHasher } from './email-hasher.ts'
import { ATTESTATION_LIFETIME_SECONDS, requireBytes32, requireObject } from './requests.ts'
import type { ContentStore, PaymentSource } from './types.ts'

export interface AttestorOptions {
  signer: LocalAccount
  chainId: number
  contract: Address
  emailId: EmailHasher
  source: PaymentSource
  store: ContentStore
  now?: () => number
}

/** Turns proof of payment into signed records. It never decides which reviews are published. */
export class AttestorService {
  readonly #signer: LocalAccount
  readonly #domain: ReturnType<typeof attestationDomain>
  readonly #emailId: EmailHasher
  readonly #source: PaymentSource
  readonly #store: ContentStore
  readonly #now: () => number

  constructor({ signer, chainId, contract, emailId, source, store, now = Date.now }: AttestorOptions) {
    this.#signer = signer
    this.#domain = attestationDomain(chainId, contract)
    this.#emailId = emailId
    this.#source = source
    this.#store = store
    this.#now = now
  }

  /** Signs a payment for one reviewer, so a copied attestation is useless to anyone else. */
  async attestPayment(input: unknown): Promise<AttestedPayment> {
    const body = requireObject(input)
    const { transactionId, reviewer } = body
    const entityId = requireBytes32(body.entityId, 'entityId')
    if (typeof transactionId !== 'string' || transactionId.trim() === '') {
      throw new AttestorError('INVALID_REQUEST', 'transactionId is required')
    }
    if (typeof reviewer !== 'string' || !isAddress(reviewer)) {
      throw new AttestorError('INVALID_REQUEST', 'reviewer must be an Ethereum address')
    }

    const transaction = await this.#source.findTransaction(transactionId.trim())
    if (!transaction) throw new AttestorError('TRANSACTION_NOT_FOUND', 'No payment matches this transaction ID')
    if (transaction.status !== 'succeeded') {
      throw new AttestorError('TRANSACTION_NOT_SETTLED', 'This payment has not been completed')
    }
    const payeeId =
      transaction.payeeEmail === undefined
        ? entityIdFor(this.#source.name, transaction.merchantId)
        : this.#emailId(normalizeEmail(transaction.payeeEmail))
    if (payeeId !== entityId) {
      throw new AttestorError('ENTITY_MISMATCH', 'This payment was made to someone else')
    }

    const paidAt = Date.parse(transaction.paidAt)
    // This is a fault in the source, not the request. The message reaches the log, so it must not name the transaction.
    if (Number.isNaN(paidAt) || !Number.isSafeInteger(transaction.amount) || transaction.amount <= 0) {
      throw new Error(`Payment source "${this.#source.name}" returned an invalid date or amount`)
    }
    const payment: Payment = {
      paymentKey: paymentKeyFor(this.#source.name, transaction.id),
      entityId,
      reviewer: getAddress(reviewer),
      amount: BigInt(transaction.amount),
      currency: encodeCurrency(transaction.currency),
      paidAt: BigInt(Math.floor(paidAt / 1000)),
      proofType: this.#source.proofType,
      expiresAt: BigInt(Math.floor(this.#now() / 1000) + ATTESTATION_LIFETIME_SECONDS),
    }
    const signature = await this.#signer.signTypedData({
      domain: this.#domain,
      types: attestationTypes,
      primaryType: 'Payment',
      message: payment,
    })
    return { payment: paymentToJson(payment), signature }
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

  /** Stores review text. A current attestation is required, so only verified customers can spend storage funds. */
  async storeReview(input: unknown): Promise<{ arweaveTxId: string }> {
    const body = requireObject(input)
    const payment = parsePayment(body.payment)
    if (!isHex(body.signature)) throw new AttestorError('INVALID_REQUEST', 'signature must be hex')
    let document: ReviewDocument
    try {
      document = parseReviewDocument(body.document)
    } catch (error) {
      throw new AttestorError('INVALID_REQUEST', (error as Error).message)
    }

    const signed = await verifyTypedData({
      address: this.#signer.address,
      domain: this.#domain,
      types: attestationTypes,
      primaryType: 'Payment',
      message: payment,
      signature: body.signature,
    }).catch(() => false) // It throws on signatures and field values that cannot be encoded.
    if (!signed) throw new AttestorError('INVALID_ATTESTATION', 'The payment attestation is not valid')
    if (payment.expiresAt * 1000n < BigInt(this.#now())) {
      throw new AttestorError('INVALID_ATTESTATION', 'The payment attestation has expired')
    }
    if (document.entityId !== payment.entityId || document.paymentKey !== payment.paymentKey) {
      throw new AttestorError('INVALID_REQUEST', 'The review does not match its payment attestation')
    }
    return { arweaveTxId: await this.#store.store(encodeReviewDocument(document)) }
  }
}

function parsePayment(value: unknown): Payment {
  const json = requireObject(value)
  const { reviewer, currency, proofType } = json
  if (typeof reviewer !== 'string' || !isAddress(reviewer) || !isHex(currency) || typeof proofType !== 'number') {
    throw new AttestorError('INVALID_REQUEST', 'payment is malformed')
  }
  const integer = (field: 'amount' | 'paidAt' | 'expiresAt'): string => {
    const text = json[field]
    if (typeof text !== 'string' || !/^\d{1,20}$/.test(text)) {
      throw new AttestorError('INVALID_REQUEST', `payment.${field} must be a decimal string`)
    }
    return text
  }
  return paymentFromJson({
    paymentKey: requireBytes32(json.paymentKey, 'payment.paymentKey'),
    entityId: requireBytes32(json.entityId, 'payment.entityId'),
    reviewer,
    currency,
    proofType: proofType as Payment['proofType'],
    amount: integer('amount'),
    paidAt: integer('paidAt'),
    expiresAt: integer('expiresAt'),
  })
}
