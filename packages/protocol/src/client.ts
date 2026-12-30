import {
  createPublicClient,
  createWalletClient,
  http,
  type Address,
  type Hex,
  type PublicClient,
  type WriteContractParameters,
} from 'viem'
import {
  decodeCurrency,
  isBytes32,
  paymentFromJson,
  type AttestedEntity,
  type AttestedPayment,
  type ProofType,
} from './attestation.ts'
import { AttestorError, type AttestorErrorCode } from './errors.ts'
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

const PAGE_SIZE = 50
const CONTENT_TIMEOUT_MS = 10_000
const ATTESTOR_TIMEOUT_MS = 30_000

/**
 * Reads and writes Opidex. Writes go through accounts that the RPC node itself unlocks,
 * which only a local development chain offers. Injected wallets are tracked in TASKLIST.md.
 */
export class OpidexClient {
  readonly deployment: Deployment
  readonly #attestorUrl: string
  readonly #public: PublicClient
  readonly #contentTimeoutMs: number

  constructor(deployment: Deployment, attestorUrl: string, contentTimeoutMs = CONTENT_TIMEOUT_MS) {
    this.deployment = deployment
    this.#attestorUrl = attestorUrl
    this.#contentTimeoutMs = contentTimeoutMs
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
    await this.#send(account, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account,
        functionName: 'registerAccount',
        args: [handle],
      }),
    )
  }

  async listEntities(): Promise<EntitySummary[]> {
    const entities: EntitySummary[] = []
    for (;;) {
      const page = await this.#public.readContract({
        ...this.#contract,
        functionName: 'listEntities',
        args: [BigInt(entities.length), BigInt(PAGE_SIZE)],
      })
      entities.push(...page.map(toEntity))
      if (page.length < PAGE_SIZE) return entities
    }
  }

  /** Returns null when no profile has been opened. */
  async getEntity(entityId: Hex): Promise<EntitySummary | null> {
    const entity = await this.#public.readContract({ ...this.#contract, functionName: 'getEntity', args: [entityId] })
    return entity.openedAt === 0n ? null : toEntity(entity)
  }

  /** Opens an unofficial profile for a merchant that the attestor recognizes. */
  async openEntity(account: Address, entityId: Hex): Promise<void> {
    const entity = await this.#post<AttestedEntity>('/v1/entities/attest', { entityId })
    await this.#send(account, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account,
        functionName: 'openEntity',
        args: [entity.entityId, entity.name, entity.signature],
      }),
    )
  }

  async listReviews(entityId: Hex): Promise<PublishedReview[]> {
    if (!isBytes32(entityId)) throw new Error('entityId must be a lowercase 32-byte hex value')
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
          this.#readDocument(arweaveTxId, { ...review, entityId }),
        ])
        if (!handle) throw new Error(`Reviewer ${review.reviewer} has no registered handle`)
        return {
          paymentKey: review.paymentKey,
          reviewer: review.reviewer,
          handle,
          amount: review.amount,
          currency: decodeCurrency(review.currency),
          paidAt: Number(review.paidAt),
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
  async submitReview(input: SubmitReviewInput): Promise<{ arweaveTxId: string }> {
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
    if (!(await this.getEntity(entityId))) {
      try {
        await this.openEntity(account, entityId)
      } catch (error) {
        // Another reviewer may have opened the same profile first, which is just as good.
        if (!(await this.getEntity(entityId))) throw error
      }
    }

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

    await this.#send(account, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account,
        functionName: 'submitReview',
        args: [payment, attested.signature, arweaveIdToHex(arweaveTxId), contentHash],
      }),
    )
    return { arweaveTxId }
  }

  async #send(account: Address, simulate: () => Promise<{ request: unknown }>): Promise<void> {
    const { request } = await simulate()
    const wallet = createWalletClient({ account, transport: http(this.deployment.rpcUrl) })
    const hash = await wallet.writeContract({ ...(request as WriteContractParameters), chain: null })
    const receipt = await this.#public.waitForTransactionReceipt({ hash })
    if (receipt.status === 'success') return
    // Another transaction won a race after the simulation. Simulating again names the reason.
    await simulate()
    throw new Error(`Transaction ${hash} reverted`)
  }

  async #fetchContent(arweaveTxId: string): Promise<Uint8Array> {
    const response = await fetch(`${this.deployment.arweaveUrl}/${arweaveTxId}`, {
      signal: AbortSignal.timeout(this.#contentTimeoutMs),
    })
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

function toEntity(entity: { id: Hex; name: string; reviewCount: bigint }): EntitySummary {
  return {
    id: entity.id,
    name: entity.name,
    reviewCount: Number(entity.reviewCount),
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(ATTESTOR_TIMEOUT_MS) })
  if (response.ok) return (await response.json()) as T
  // A proxy in front of a stopped attestor answers without our JSON error body.
  const body = (await response.json().catch(() => null)) as {
    error?: { code: AttestorErrorCode; message: string }
  } | null
  if (!body?.error) throw new AttestorError('UNAVAILABLE', `The attestor is not available (HTTP ${response.status})`)
  throw new AttestorError(body.error.code, body.error.message)
}
