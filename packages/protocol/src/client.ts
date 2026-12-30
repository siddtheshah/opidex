import {
  createPublicClient,
  createWalletClient,
  http,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem'
import {
  decodeCurrency,
  paymentFromJson,
  type AttestedEntity,
  type AttestedPayment,
  type ProofType,
} from './attestation.ts'
import { opidexAbi } from './generated/abi.ts'
import {
  arweaveIdFromHex,
  arweaveIdToHex,
  encodeReviewDocument,
  hashContent,
  parseReviewDocument,
  type ReviewDocument,
} from './review-document.ts'

/** Public deployment settings, served by the attestor at /v1/config. */
export interface Deployment {
  chainId: number
  contract: Address
  rpcUrl: string
  arweaveUrl: string
}

export interface EntitySummary {
  id: Hex
  name: string
  openedAt: number
  reviewCount: number
}

/** `document` is null when the stored text is unavailable or fails its on-chain hash check. */
export interface PublishedReview {
  paymentKey: Hex
  reviewer: Address
  handle: string
  amount: bigint
  currency: string
  paidAt: number
  submittedAt: number
  proofType: ProofType
  arweaveTxId: string
  document: ReviewDocument | null
  documentError: string | null
}

export interface SubmitReviewInput {
  account: Address
  entityId: Hex
  transactionId: string
  title: string
  body: string
}

export class AttestorError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'AttestorError'
    this.code = code
  }
}

const PAGE_SIZE = 50

/**
 * Reads and writes Opidex. Writes go through accounts that the RPC node itself unlocks,
 * which only a local development chain offers. Injected wallets are tracked in TASKLIST.md.
 */
export class OpidexClient {
  readonly deployment: Deployment
  readonly #attestorUrl: string
  readonly #public: PublicClient

  constructor(deployment: Deployment, attestorUrl: string) {
    this.deployment = deployment
    this.#attestorUrl = attestorUrl
    this.#public = createPublicClient({ transport: http(deployment.rpcUrl), pollingInterval: 100 })
  }

  static async connect(attestorUrl: string): Promise<OpidexClient> {
    return new OpidexClient(await requestJson<Deployment>(`${attestorUrl}/v1/config`), attestorUrl)
  }

  get #contract() {
    return { address: this.deployment.contract, abi: opidexAbi } as const
  }

  localAccounts(): Promise<readonly Address[]> {
    return createWalletClient({ transport: http(this.deployment.rpcUrl) }).getAddresses()
  }

  /** Returns null when the address has not registered. */
  async handleOf(account: Address): Promise<string | null> {
    const handle = await this.#public.readContract({ ...this.#contract, functionName: 'handleOf', args: [account] })
    return handle || null
  }

  async registerAccount(account: Address, handle: string): Promise<void> {
    const { request } = await this.#public.simulateContract({
      ...this.#contract,
      account,
      functionName: 'registerAccount',
      args: [handle],
    })
    await this.#confirm(await this.#wallet(account).writeContract({ ...request, chain: null }))
  }

  async listEntities(): Promise<EntitySummary[]> {
    const total = await this.#public.readContract({ ...this.#contract, functionName: 'entityCount' })
    const entities: EntitySummary[] = []
    while (BigInt(entities.length) < total) {
      const page = await this.#public.readContract({
        ...this.#contract,
        functionName: 'listEntities',
        args: [BigInt(entities.length), BigInt(PAGE_SIZE)],
      })
      if (page.length === 0) throw new Error('The contract returned an incomplete entity list')
      entities.push(...page.map(toEntity))
    }
    return entities
  }

  /** Returns null when no profile has been opened. */
  async getEntity(entityId: Hex): Promise<EntitySummary | null> {
    const entity = await this.#public.readContract({ ...this.#contract, functionName: 'getEntity', args: [entityId] })
    return entity.openedAt === 0n ? null : toEntity(entity)
  }

  /** Opens an unofficial profile for a merchant that the attestor recognizes. */
  async openEntity(account: Address, entityId: Hex): Promise<void> {
    const entity = await this.#post<AttestedEntity>('/v1/entities/attest', { entityId })
    const { request } = await this.#public.simulateContract({
      ...this.#contract,
      account,
      functionName: 'openEntity',
      args: [entity.entityId, entity.name, entity.signature],
    })
    await this.#confirm(await this.#wallet(account).writeContract({ ...request, chain: null }))
  }

  async listReviews(entityId: Hex): Promise<PublishedReview[]> {
    const reviews: PublishedReview[] = []
    for (;;) {
      const page = await this.#public.readContract({
        ...this.#contract,
        functionName: 'listReviews',
        args: [entityId, BigInt(reviews.length), BigInt(PAGE_SIZE)],
      })
      const published = page.map(async (review): Promise<PublishedReview> => {
        const arweaveTxId = arweaveIdFromHex(review.arweaveTxId)
        const [handle, stored] = await Promise.all([
          this.handleOf(review.reviewer),
          this.#readDocument(arweaveTxId, review),
        ])
        if (!handle) throw new Error(`Reviewer ${review.reviewer} has no registered handle`)
        return {
          paymentKey: review.paymentKey,
          reviewer: review.reviewer,
          handle,
          amount: review.amount,
          currency: decodeCurrency(review.currency),
          paidAt: Number(review.paidAt),
          submittedAt: Number(review.submittedAt),
          proofType: review.proofType as ProofType,
          arweaveTxId,
          ...stored,
        }
      })
      reviews.push(...(await Promise.all(published)))
      if (page.length < PAGE_SIZE) return reviews
    }
  }

  /**
   * Attests the payment, stores the text on Arweave, checks the stored bytes, then records the review.
   * An unopened entity gets its profile first.
   */
  async submitReview(input: SubmitReviewInput): Promise<{ reviewId: bigint; hash: Hex; arweaveTxId: string }> {
    const { account, entityId } = input
    if (!(await this.handleOf(account))) throw new Error('Register an account before submitting a review')

    const attested = await this.#post<AttestedPayment>('/v1/payments/attest', {
      transactionId: input.transactionId,
      entityId,
      reviewer: account,
    })
    const payment = paymentFromJson(attested.payment)
    const used = await this.#public.readContract({
      ...this.#contract,
      functionName: 'paymentUsed',
      args: [payment.paymentKey],
    })
    if (used) throw new Error('This transaction already has a review')
    if (!(await this.getEntity(entityId))) await this.openEntity(account, entityId)

    const document: ReviewDocument = {
      schema: 'opidex-review/1',
      entityId,
      paymentKey: payment.paymentKey,
      title: input.title,
      body: input.body,
    }
    const contentHash = hashContent(encodeReviewDocument(document))
    const { arweaveTxId } = await this.#post<{ arweaveTxId: string }>('/v1/reviews', { ...attested, document })
    if (hashContent(await this.#fetchContent(arweaveTxId)) !== contentHash) {
      throw new Error('The text stored on Arweave does not match the submitted review')
    }

    const { request } = await this.#public.simulateContract({
      ...this.#contract,
      account,
      functionName: 'submitReview',
      args: [payment, attested.signature, arweaveIdToHex(arweaveTxId), contentHash],
    })
    const hash = await this.#wallet(account).writeContract({ ...request, chain: null })
    const receipt = await this.#confirm(hash)
    const [event] = parseEventLogs({ abi: opidexAbi, eventName: 'ReviewSubmitted', logs: receipt.logs })
    if (!event) throw new Error(`Transaction ${hash} did not record a review`)
    return { reviewId: event.args.reviewId, hash, arweaveTxId }
  }

  #wallet(account: Address) {
    return createWalletClient({ account, transport: http(this.deployment.rpcUrl) })
  }

  async #confirm(hash: Hex) {
    const receipt = await this.#public.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') throw new Error(`Transaction ${hash} reverted`)
    return receipt
  }

  async #fetchContent(arweaveTxId: string): Promise<Uint8Array> {
    const response = await fetch(`${this.deployment.arweaveUrl}/${arweaveTxId}`)
    if (!response.ok) throw new Error(`Arweave returned ${response.status} for ${arweaveTxId}`)
    return new Uint8Array(await response.arrayBuffer())
  }

  /** One unavailable or altered document must not hide an entity's other reviews. */
  async #readDocument(
    arweaveTxId: string,
    review: { contentHash: Hex; entityId: Hex; paymentKey: Hex },
  ): Promise<Pick<PublishedReview, 'document' | 'documentError'>> {
    try {
      const bytes = await this.#fetchContent(arweaveTxId)
      if (hashContent(bytes) !== review.contentHash) throw new Error('Stored text does not match its on-chain hash')
      const document = parseReviewDocument(JSON.parse(new TextDecoder().decode(bytes)))
      if (document.entityId !== review.entityId || document.paymentKey !== review.paymentKey) {
        throw new Error('Stored text belongs to a different review')
      }
      return { document, documentError: null }
    } catch (error) {
      return { document: null, documentError: error instanceof Error ? error.message : String(error) }
    }
  }

  #post<T>(path: string, body: unknown): Promise<T> {
    return requestJson<T>(`${this.#attestorUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
}

function toEntity(entity: { id: Hex; name: string; openedAt: bigint; reviewCount: bigint }): EntitySummary {
  return {
    id: entity.id,
    name: entity.name,
    openedAt: Number(entity.openedAt),
    reviewCount: Number(entity.reviewCount),
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const body = (await response.json()) as T | { error: { code: string; message: string } }
  if (!response.ok) {
    const { error } = body as { error: { code: string; message: string } }
    throw new AttestorError(error.code, error.message)
  }
  return body as T
}
