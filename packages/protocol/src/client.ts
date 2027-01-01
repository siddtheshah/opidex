import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  zeroAddress,
  zeroHash,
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
import {
  CLAIM_SUBJECT,
  emailLinkKeys,
  emailLinkSecretMessage,
  type EmailBinding,
  type EmailClaim,
  type EmailClaimJson,
  type EmailLinkKeys,
  type SigningKey,
} from './email.ts'
import { AttestorError, type AttestorErrorCode } from './errors.ts'
import { opidexAbi } from './generated/abi.ts'
import { deadlineOf, openReport, type ReportedPayment, type ReportParty, type ReportRole } from './report.ts'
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
  /** The mail providers whose signatures count. The contract stores only a hash of this list. */
  signingKeys: readonly SigningKey[]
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

/** A profile that belongs to an email account. Only a keyed hash of the email is public. */
export interface EmailProfile {
  id: Hex
  reviewCount: number
  /** Number of claims so far. It stays when a claim ends. */
  claimCount: bigint
  /** Null while nobody holds the profile. */
  claim: EmailProfileClaim | null
}

export interface EmailProfileClaim {
  commitment: Hex
  expiresAt: number
  /** The profile behind the claim, if its owner chose to be public. */
  publicOwner: { address: Address; handle: string } | null
}

/** A claim that waits for its message. The claimant sends one with exactly this subject from the email account. */
export interface EmailClaimDraft extends Omit<EmailBinding, 'emailId'> {
  subject: string
  claimCode: Hex
  claim: EmailClaim
}

/** Turns the sent message into a zero-knowledge proof, without the message leaving the device. */
export type ProveEmail = (message: string, draft: EmailClaimDraft) => Promise<Hex>

export interface SubmitReviewInput extends ReviewInput {
  entityId: Hex
}

export interface ReviewInput {
  address: Address
  transactionId: string
  title: string
  body: string
}

/** What everyone can see about a reported payment. */
export interface PublicReport {
  id: Hex
  /** When reviews of this payment close, in Unix seconds. */
  deadline: number
  mocked: boolean
}

/** A reported payment as its two sides see it. Either side may review the other until the deadline. */
export interface TransactionReport extends PublicReport, Omit<ReportedPayment, 'currency' | 'paidAt'> {
  /** The side that opened the report. */
  role: ReportRole
  currency: string
  paidAt: number
}

/** `transactionId` and `party` come from the evidence of the side that asks. */
export interface ReportInput {
  transactionId: string
  party: ReportParty
}

const PAGE_SIZE = 50
const CONTENT_TIMEOUT_MS = 10_000
const ATTESTOR_TIMEOUT_MS = 30_000

/**
 * Reads and writes Opidex. Writes go through addresses that the RPC node itself unlocks,
 * which only a local development chain offers. Injected wallets are tracked in TASKLIST.md.
 */
export class OpidexClient {
  readonly deployment: Deployment
  readonly #attestorUrl: string
  readonly #public: PublicClient
  readonly #contentTimeoutMs: number
  readonly #linkSecrets = new Map<Address, Promise<Hex>>()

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

  localAddresses(): Promise<readonly Address[]> {
    return createWalletClient({ transport: http(this.deployment.rpcUrl) }).getAddresses()
  }

  /** Returns null when the address has no registered profile. */
  async handleOf(address: Address): Promise<string | null> {
    const handle = await this.#public.readContract({ ...this.#contract, functionName: 'handleOf', args: [address] })
    return handle || null
  }

  async registerProfile(address: Address, handle: string): Promise<void> {
    await this.#send(address, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account: address,
        functionName: 'registerProfile',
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
  async openEntity(address: Address, entityId: Hex): Promise<void> {
    const entity = await this.#post<AttestedEntity>('/v1/entities/attest', { entityId })
    await this.#send(address, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account: address,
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
  submitReview(input: SubmitReviewInput): Promise<{ arweaveTxId: string }> {
    return this.#submitReview(input, () => this.openEntity(input.address, input.entityId))
  }

  /** Reviews a payee that is known only by email. If the email has no profile, this creates an unclaimed one. */
  async submitEmailReview({ email, ...input }: ReviewInput & { email: string }): Promise<{ arweaveTxId: string }> {
    const { emailId } = await this.lookUpEmail(email)
    return this.#submitReview({ ...input, entityId: emailId }, () => this.createEmailProfile(email))
  }

  async #submitReview(input: SubmitReviewInput, openProfile: () => Promise<unknown>): Promise<{ arweaveTxId: string }> {
    const { address, entityId } = input
    if (!(await this.handleOf(address))) throw new Error('Register a profile before submitting a review')

    const attested = await this.#post<AttestedPayment>('/v1/payments/attest', {
      transactionId: input.transactionId,
      entityId,
      reviewer: address,
    })
    const payment = paymentFromJson(attested.payment)
    const used = await this.#public.readContract({
      ...this.#contract,
      functionName: 'paymentUsed',
      args: [payment.paymentKey],
    })
    if (used) throw new Error('This transaction already has a review')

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

    // A profile is permanent, so it is opened only once the review itself is known to be good.
    if (!(await this.getEntity(entityId))) {
      try {
        await openProfile()
      } catch (error) {
        // Another reviewer may have opened the same profile first, which is just as good.
        if (!(await this.getEntity(entityId))) throw error
      }
    }

    await this.#send(address, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account: address,
        functionName: 'submitReview',
        args: [payment, attested.signature, arweaveIdToHex(arweaveTxId), contentHash],
      }),
    )
    return { arweaveTxId }
  }

  /**
   * Reports a payment for one of its sides, which lets each side review the other. The relay sends it, so nothing public
   * shows who reported. The other side does not have to act or have a profile, and may report the same payment without
   * any effect.
   */
  async reportTransaction({ transactionId, party }: ReportInput): Promise<TransactionReport> {
    const { reportId } = await this.#post<{ reportId: Hex }>('/v1/reports', { transactionId, ...party })
    const report = await this.#findReport({ transactionId, party }, reportId)
    if (!report) throw new Error('The relay did not record a report that you can read')
    return report
  }

  /**
   * Finds the report of a payment without asking the attestor. Returns null if there is none that this side can open.
   * If the payment was corrected and reported again, this is the newest report on this chain.
   */
  findReport(input: ReportInput): Promise<TransactionReport | null> {
    return this.#findReport(input)
  }

  async listReports(): Promise<PublicReport[]> {
    return (await this.#reportEvents()).map(({ args }) => toPublicReport(args))
  }

  /** Nothing public says whom a report concerns, so this tries each one. */
  async #findReport({ transactionId, party }: ReportInput, reportId?: Hex): Promise<TransactionReport | null> {
    for (const { args } of (await this.#reportEvents(reportId)).reverse()) {
      const payment = await openReport(args, transactionId.trim(), party)
      if (payment) {
        const { currency, paidAt } = payment
        return { ...payment, ...toPublicReport(args), currency: decodeCurrency(currency), paidAt: Number(paidAt) }
      }
    }
    return null
  }

  #reportEvents(reportId?: Hex) {
    return this.#public.getContractEvents({
      ...this.#contract,
      eventName: 'TransactionReported',
      args: { reportId },
      fromBlock: 0n,
      strict: true,
    })
  }

  /**
   * Finds the profile ID for an email account. Only the attestor can compute it, because it holds the hash key.
   * The email is sent to the attestor and nowhere else.
   */
  async lookUpEmail(email: string): Promise<{ emailId: Hex; profile: EmailProfile | null }> {
    const { emailId } = await this.#post<{ emailId: Hex }>('/v1/emails/lookup', { email })
    return { emailId, profile: await this.getEmailProfile(emailId) }
  }

  /** Returns null when no profile has been opened. */
  async getEmailProfile(emailId: Hex): Promise<EmailProfile | null> {
    const profile = await this.#public.readContract({
      ...this.#contract,
      functionName: 'getEmailProfile',
      args: [emailId],
    })
    return profile.openedAt === 0n ? null : this.#toEmailProfile(profile)
  }

  async listEmailProfiles(): Promise<EmailProfile[]> {
    const profiles: EmailProfile[] = []
    for (;;) {
      const page = await this.#public.readContract({
        ...this.#contract,
        functionName: 'listEmailProfiles',
        args: [BigInt(profiles.length), BigInt(PAGE_SIZE)],
      })
      profiles.push(...(await Promise.all(page.map((profile) => this.#toEmailProfile(profile)))))
      if (page.length < PAGE_SIZE) return profiles
    }
  }

  /** Opens an unclaimed profile through the relay, so nothing public shows who created it. */
  async createEmailProfile(email: string): Promise<EmailProfile> {
    const { emailId } = await this.#post<{ emailId: Hex }>('/v1/emails/open', { email })
    const profile = await this.#readBack(emailId)
    if (!profile) throw new Error('The relay did not create the profile')
    return profile
  }

  /** Starts a claim: works out which message the claimant has to send. It counts for about 256 blocks. */
  async prepareEmailClaim(address: Address, email: string): Promise<EmailClaimDraft> {
    if (!(await this.handleOf(address))) throw new Error('Register a profile before claiming an email account')
    const { emailId, ...binding } = await this.#post<EmailBinding>('/v1/emails/bind', { email })
    const [profile, latestBlock] = await Promise.all([this.getEmailProfile(emailId), this.#public.getBlockNumber()])
    const claimNumber = (profile?.claimCount ?? 0n) + 1n
    // A call that runs on the latest block can read only the hashes of the ones before it.
    const anchorBlock = latestBlock - 1n
    const { commitment } = await this.#linkKeys(address, emailId, claimNumber)
    const claimCode = await this.#public.readContract({
      ...this.#contract,
      functionName: 'claimCode',
      args: [emailId, commitment, claimNumber, anchorBlock],
    })
    return {
      ...binding,
      subject: CLAIM_SUBJECT + claimCode.slice(4),
      claimCode,
      claim: { emailId, commitment, claimNumber, anchorBlock, blindedEmail: binding.blindedEmail },
    }
  }

  /**
   * Links an email account to the registered profile that prepared the claim. One profile can hold several. The link
   * is hidden: the relay sends it, and neither the chain nor the attestor sees the address or the message. It replaces
   * any earlier claim on the email account.
   */
  async claimEmail(draft: EmailClaimDraft, message: string, prove: ProveEmail): Promise<EmailProfile> {
    const { claim, signature } = draft
    const proof = await prove(message, draft)
    const json: EmailClaimJson = {
      ...claim,
      claimNumber: claim.claimNumber.toString(),
      anchorBlock: claim.anchorBlock.toString(),
    }
    await this.#post('/v1/emails/claim', { claim: json, signature, proof })
    const claimed = await this.#readBack(claim.emailId)
    if (claimed?.claim?.commitment !== claim.commitment) throw new Error('The relay did not record this claim')
    return claimed
  }

  /** Finds the emails that an address has claimed by recomputing each hidden link, so nothing has to be stored on the device. */
  async listClaimedEmails(address: Address): Promise<EmailProfile[]> {
    const claimed: EmailProfile[] = []
    for (const profile of await this.listEmailProfiles()) {
      if (!profile.claim) continue
      const { commitment } = await this.#linkKeys(address, profile.id, profile.claimCount)
      if (commitment === profile.claim.commitment) claimed.push(profile)
    }
    return claimed
  }

  /** Lists the email profiles that an address has chosen to show under its handle. */
  async listPublicEmails(owner: Address): Promise<EmailProfile[]> {
    return (await this.listEmailProfiles()).filter(({ claim }) => claim?.publicOwner?.address === owner)
  }

  /** Ends the claim held by an address. The email profile and its reviews stay, and it can be claimed again. */
  async releaseEmail(address: Address, emailId: Hex): Promise<void> {
    const { claimCount } = await this.#requireEmailProfile(emailId)
    const { ownerHash, releaseKey } = await this.#linkKeys(address, emailId, claimCount)
    await this.#post('/v1/emails/release', { emailId, ownerHash, releaseKey })
    const released = await this.#readBack(emailId)
    if (released?.claimCount === claimCount && released.claim) throw new Error('The relay did not release this email')
  }

  /** Shows publicly that the address owns this email profile. The record of it is permanent. */
  async publishEmailLink(address: Address, emailId: Hex): Promise<void> {
    const { claimCount } = await this.#requireEmailProfile(emailId)
    const { salt, releaseLock } = await this.#linkKeys(address, emailId, claimCount)
    await this.#send(address, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account: address,
        functionName: 'publishEmailLink',
        args: [emailId, salt, releaseLock],
      }),
    )
  }

  async #requireEmailProfile(emailId: Hex): Promise<EmailProfile> {
    const profile = await this.getEmailProfile(emailId)
    if (!profile) throw new Error('This email has no profile')
    return profile
  }

  /** Checks what the relay did. A failed read must not look like a failed change, or people would repeat it. */
  #readBack(emailId: Hex): Promise<EmailProfile | null> {
    return this.getEmailProfile(emailId).catch((cause: unknown) => {
      throw new Error('Your change was sent, but could not be confirmed. Reload the page to check it.', { cause })
    })
  }

  async #linkKeys(address: Address, emailId: Hex, claimNumber: bigint): Promise<EmailLinkKeys> {
    return emailLinkKeys(await this.#linkSecret(address), address, emailId, claimNumber)
  }

  /** Derived from a wallet signature, so the same wallet recovers its hidden links on any device. */
  #linkSecret(address: Address): Promise<Hex> {
    const known = this.#linkSecrets.get(address)
    if (known) return known
    const { chainId, contract } = this.deployment
    const secret = createWalletClient({ account: address, transport: http(this.deployment.rpcUrl) })
      .signMessage({ message: emailLinkSecretMessage(chainId, contract) })
      .then((signature) => keccak256(signature))
    this.#linkSecrets.set(address, secret)
    // A rejected signature request must not block the next attempt.
    secret.catch(() => this.#linkSecrets.delete(address))
    return secret
  }

  async #toEmailProfile(profile: {
    id: Hex
    reviewCount: bigint
    claimCount: bigint
    commitment: Hex
    linkExpiresAt: bigint
    publicOwner: Address
  }): Promise<EmailProfile> {
    const { id, claimCount, commitment, publicOwner } = profile
    const handle = publicOwner === zeroAddress ? null : await this.handleOf(publicOwner)
    return {
      id,
      reviewCount: Number(profile.reviewCount),
      claimCount,
      claim:
        commitment === zeroHash
          ? null
          : {
              commitment,
              expiresAt: Number(profile.linkExpiresAt),
              publicOwner: handle ? { address: publicOwner, handle } : null,
            },
    }
  }

  async #send(address: Address, simulate: () => Promise<{ request: unknown }>): Promise<void> {
    const { request } = await simulate()
    const wallet = createWalletClient({ account: address, transport: http(this.deployment.rpcUrl) })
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

const toPublicReport = (report: { reportId: Hex; deadlineWeek: number; mocked: boolean }): PublicReport => ({
  id: report.reportId,
  deadline: deadlineOf(report.deadlineWeek),
  mocked: report.mocked,
})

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
