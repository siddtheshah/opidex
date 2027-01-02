import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  isAddressEqual,
  slice,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WriteContractParameters,
} from 'viem'
import {
  decodeCurrency,
  isBytes32,
  ticketFromJson,
  type AttestedEntity,
  type ProofType,
  type SignedTicket,
  type SignedVolumeJson,
  type VolumeStatement,
} from './attestation.ts'
import {
  CLAIM_SUBJECT,
  type EmailBinding,
  type EmailClaim,
  type SigningKey,
} from './email.ts'
import { AttestorError, type AttestorErrorCode } from './errors.ts'
import { opidexAbi } from './generated/abi.ts'
import { deadlineOf, openReport, paidWeekOf, type ReportedPayment, type ReportParty, type ReportRole } from './report.ts'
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
  ticketId: Hex
  reviewer: Address
  handle: string
  /** Rounded to one significant digit. */
  amount: bigint
  currency: string
  /** Start of the week in which the payment was made. See `paidWeekOf`. */
  paidWeek: number
  submittedAt: number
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
  /** Null while the email account is unclaimed. */
  claim: { owner: Owner; expiresAt: number } | null
}

/** Whoever registered a profile: its address and its handle. */
export interface Owner {
  address: Address
  handle: string
}

/** A registered profile with the emails it holds. It has one set of reviews, whichever email they were written about. */
export interface ClaimedProfile extends Owner {
  /** Includes reviews of emails that it no longer holds, from before it lost them. */
  reviewCount: number
  emails: { id: Hex; reviewCount: number; expiresAt: number }[]
}

/** The kinds of profile, numbered as in the contract. */
export const ProfileKind = { Business: 0, Email: 1, Registered: 2 } as const
export type ProfileKind = (typeof ProfileKind)[keyof typeof ProfileKind]

/** Reviews and sales of one profile in one currency and with one kind of proof. Amounts are rounded, in minor units. */
export interface ProfileTotal {
  currency: string
  proofType: ProofType
  reviewCount: number
  /** What was paid in the payments with a review. */
  reviewed: bigint
  /** The sales that the seller paid a fee to count, with or without a review. */
  volume: bigint
}

/** A profile with its totals, as the contract keeps them. */
export interface ProfileTotals {
  /** The address of a registered profile, or the ID of a business or an email. */
  id: Hex
  kind: ProfileKind
  /** The name of a business or the handle of a registered profile. Emails are not public, so they have none. */
  name: string | null
  reviewCount: number
  totals: ProfileTotal[]
}

/** The sales of an email in one currency, ready to be counted for `fee` in wei. */
export interface VolumeQuote {
  currency: string
  proofType: ProofType
  /** All sales counted after this, including those counted before. */
  amount: bigint
  fee: bigint
  statement: VolumeStatement
  signature: Hex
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
  /** The email that paid. The profile at `address` has to hold it. */
  payerEmail: string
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
/** Takes about 21 million gas. Nodes commonly allow 50 million for one read. */
const INDEX_PAGE_SIZE = 1000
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

  /**
   * Lists every profile that has a review or paid volume, straight from the contract's index. An email that a registered
   * profile holds is left out, because it counts in that profile's totals.
   */
  async listProfiles(pageSize = INDEX_PAGE_SIZE): Promise<ProfileTotals[]> {
    // One block for all pages, so that a claim in between cannot count an email twice or not at all.
    const blockNumber = await this.#public.getBlockNumber({ cacheTime: 0 })
    const size = await this.#public.readContract({ ...this.#contract, functionName: 'profileCount', blockNumber })
    const profiles: ProfileTotals[] = []
    for (let offset = 0; offset < size; offset += pageSize) {
      const page = await this.#public.readContract({
        ...this.#contract,
        functionName: 'listProfiles',
        args: [BigInt(offset), BigInt(pageSize)],
        blockNumber,
      })
      profiles.push(...page.filter(({ holder }) => holder === zeroAddress).map(toProfileTotals))
    }
    return profiles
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

  /** Lists the reviews of one business or one email, oldest first. */
  async listReviews(entityId: Hex, limit = Infinity): Promise<PublishedReview[]> {
    if (!isBytes32(entityId)) throw new Error('entityId must be a lowercase 32-byte hex value')
    const reviews: PublishedReview[] = []
    for (;;) {
      const size = Math.min(PAGE_SIZE, limit - reviews.length)
      const page = await this.#public.readContract({
        ...this.#contract,
        functionName: 'listReviews',
        args: [entityId, BigInt(reviews.length), BigInt(size)],
      })
      const published = page.map(async (review): Promise<PublishedReview> => {
        const arweaveTxId = arweaveIdFromHex(review.arweaveTxId)
        const [handle, stored] = await Promise.all([
          this.handleOf(review.reviewer),
          this.#readDocument(arweaveTxId, { ...review, entityId }),
        ])
        if (!handle) throw new Error(`Reviewer ${review.reviewer} has no registered handle`)
        return {
          ticketId: review.ticketId,
          reviewer: review.reviewer,
          handle,
          amount: review.amount,
          currency: decodeCurrency(review.currency),
          paidWeek: paidWeekOf(review.deadlineWeek),
          submittedAt: Number(review.submittedAt),
          proofType: review.proofType as ProofType,
          arweaveTxId,
          ...stored,
        }
      })
      reviews.push(...(await Promise.all(published)))
      if (page.length < PAGE_SIZE || reviews.length === limit) return reviews
    }
  }

  /**
   * Reviews a payment that the profile at `address` made from one of its emails. It reports the payment if nobody has,
   * stores the text on Arweave, checks the stored bytes, then records the review. An unopened entity gets its profile first.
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
    const { address, entityId, transactionId, payerEmail } = input
    if (!(await this.handleOf(address))) throw new Error('Register a profile before submitting a review')

    const signed = await this.#post<SignedTicket>('/v1/reviews/ticket', { transactionId, email: payerEmail, entityId })
    const ticket = ticketFromJson(signed.ticket)
    // The contract checks all of this again. Checking first keeps a refused review off both chains.
    const [used, payer, payee] = await Promise.all([
      this.#public.readContract({ ...this.#contract, functionName: 'ticketUsed', args: [ticket.id] }),
      this.getEmailProfile(ticket.payerId),
      this.getEmailProfile(ticket.payeeId),
    ])
    if (used) throw new Error('This transaction already has a review')
    const holds = (profile: EmailProfile | null) => !!profile?.claim && isAddressEqual(profile.claim.owner.address, address)
    if (!holds(payer)) throw new Error('Claim the email account that paid before submitting a review')
    if (holds(payee)) throw new Error('You cannot review a payment between two emails of your own profile')

    const document: ReviewDocument = {
      schema: 'opidex-review/2',
      entityId,
      ticketId: ticket.id,
      title: input.title,
      body: input.body,
    }
    const contentHash = hashContent(encodeReviewDocument(document))

    const report = await this.reportTransaction({ transactionId, party: { email: payerEmail } })
    if (report.id !== ticket.reportId) throw new Error('The details of this payment just changed. Submit again')
    if (report.deadline * 1000 <= Date.now()) throw new Error('Reviews of this payment are closed')

    const { arweaveTxId } = await this.#post<{ arweaveTxId: string }>('/v1/reviews', { ...signed, document })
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
        args: [ticket, signed.signature, arweaveIdToHex(arweaveTxId), contentHash],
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
    const report = await this.#openReport({ transactionId, party }, reportId)
    if (!report) throw new Error('The relay did not record a report that you can read')
    return report
  }

  /**
   * Finds the report of a payment for one of its sides. Returns null if the payment, as it is now, has not been reported.
   *
   * A corrected payment can have several reports, and the chain cannot tell which one is right, because a correction can
   * be undone. So this asks the attestor for the ID. Without the attestor, `openReport` still reads any report.
   */
  async findReport({ transactionId, party }: ReportInput): Promise<TransactionReport | null> {
    const { reportId } = await this.#post<{ reportId: Hex }>('/v1/reports/current', { transactionId, ...party })
    return this.#openReport({ transactionId, party }, reportId)
  }

  async listReports(): Promise<PublicReport[]> {
    return (await this.#reportEvents()).map(({ args }) => toPublicReport(args))
  }

  async #openReport({ transactionId, party }: ReportInput, reportId: Hex): Promise<TransactionReport | null> {
    const [event] = await this.#reportEvents(reportId)
    const payment = event && (await openReport(event.args, transactionId.trim(), party))
    if (!payment) return null
    const { currency, paidAt } = payment
    return { ...payment, ...toPublicReport(event.args), currency: decodeCurrency(currency), paidAt: Number(paidAt) }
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

  /** Opens an unclaimed profile through the relay, so nothing public shows who created it. */
  async createEmailProfile(email: string): Promise<EmailProfile> {
    const { emailId } = await this.#post<{ emailId: Hex }>('/v1/emails/open', { email })
    // A failed read must not look like a failed change, or people would repeat it.
    const profile = await this.getEmailProfile(emailId).catch((cause: unknown) => {
      throw new Error('The profile was created, but could not be read. Reload the page to check it.', { cause })
    })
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
    const claimCode = await this.#public.readContract({
      ...this.#contract,
      functionName: 'claimCode',
      args: [emailId, address, claimNumber, anchorBlock],
    })
    return {
      ...binding,
      subject: CLAIM_SUBJECT + claimCode.slice(4),
      claimCode,
      claim: { emailId, claimNumber, anchorBlock, blindedEmail: binding.blindedEmail },
    }
  }

  /**
   * Adds an email account, with all its reviews, to the registered profile that prepared the claim. One profile can hold
   * several. Everyone can see that they belong together. It replaces any earlier claim on the email account.
   */
  async claimEmail(address: Address, draft: EmailClaimDraft, message: string, prove: ProveEmail): Promise<void> {
    const proof = await prove(message, draft)
    await this.#send(address, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account: address,
        functionName: 'claimEmail',
        args: [draft.claim, draft.signature, proof],
      }),
    )
  }

  /** Takes an email off a profile. Its reviews so far count for both, and the email can be claimed again. */
  async releaseEmail(address: Address, emailId: Hex): Promise<void> {
    await this.#send(address, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account: address,
        functionName: 'releaseEmail',
        args: [emailId],
      }),
    )
  }

  /**
   * Works out what it costs to count sales of an email. It reports the payments that nobody has reported yet, and returns
   * one quote for each currency with sales to add. Name every sale so far, because each statement replaces the last one.
   */
  async quoteVolume(email: string, transactionIds: readonly string[]): Promise<VolumeQuote[]> {
    const signed = await this.#post<SignedVolumeJson[]>('/v1/volume', { email, transactionIds })
    const quotes = signed.map(async ({ signature, ...json }): Promise<VolumeQuote | null> => {
      const statement: VolumeStatement = {
        ...json, amount: BigInt(json.amount), weiPerUnit: BigInt(json.weiPerUnit), expiresAt: BigInt(json.expiresAt),
      }
      try {
        const fee = await this.#public.readContract({ ...this.#contract, functionName: 'volumeFee', args: [statement] })
        const { currency, proofType, amount } = statement
        return { currency: decodeCurrency(currency), proofType, amount, fee, statement, signature }
      } catch (error) {
        const revert = error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionRevertedError)
        if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName === 'VolumeNotHigher') return null
        throw error
      }
    })
    return (await Promise.all(quotes)).filter((quote) => quote !== null)
  }

  /** Pays the fee of a quote, which is burned, and counts the sales for the profile that holds the email. */
  async payForVolume(address: Address, { statement, signature, fee }: VolumeQuote): Promise<void> {
    await this.#send(address, () =>
      this.#public.simulateContract({
        ...this.#contract,
        account: address,
        functionName: 'payForVolume',
        args: [statement, signature],
        value: fee,
      }),
    )
  }

  /** Returns null when the address has no registered profile. */
  async getClaimedProfile(address: Address): Promise<ClaimedProfile | null> {
    const [handle, held] = await Promise.all([this.handleOf(address), this.#listHeldEmails(address)])
    if (!handle) return null
    return {
      address,
      handle,
      reviewCount: held.reduce((sum, { reviewCount }) => sum + reviewCount, 0),
      emails: held.filter(({ expiresAt }) => expiresAt > 0),
    }
  }

  /** Lists every review that counts for a registered profile, whichever of its emails it was written about, oldest first. */
  async listProfileReviews(address: Address): Promise<PublishedReview[]> {
    const held = (await this.#listHeldEmails(address)).filter(({ reviewCount }) => reviewCount > 0)
    const reviews = await Promise.all(held.map(({ id, reviewCount }) => this.listReviews(id, reviewCount)))
    return reviews.flat().sort((a, b) => a.submittedAt - b.submittedAt)
  }

  async #listHeldEmails(address: Address): Promise<ClaimedProfile['emails']> {
    const held: ClaimedProfile['emails'] = []
    for (;;) {
      const page = await this.#public.readContract({
        ...this.#contract,
        functionName: 'listHeldEmails',
        args: [address, BigInt(held.length), BigInt(PAGE_SIZE)],
      })
      held.push(...page.map(({ id, reviewCount, linkExpiresAt }) => ({
        id, reviewCount: Number(reviewCount), expiresAt: Number(linkExpiresAt),
      })))
      if (page.length < PAGE_SIZE) return held
    }
  }

  async #toEmailProfile(profile: {
    id: Hex
    reviewCount: bigint
    claimCount: bigint
    owner: Address
    linkExpiresAt: bigint
  }): Promise<EmailProfile> {
    const { id, claimCount, owner } = profile
    const handle = owner === zeroAddress ? null : await this.handleOf(owner)
    return {
      id,
      reviewCount: Number(profile.reviewCount),
      claimCount,
      claim: handle ? { owner: { address: owner, handle }, expiresAt: Number(profile.linkExpiresAt) } : null,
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
    review: { contentHash: Hex; entityId: Hex; ticketId: Hex },
  ): Promise<Pick<PublishedReview, 'document' | 'documentError'>> {
    try {
      const bytes = await this.#fetchContent(arweaveTxId)
      if (hashContent(bytes) !== review.contentHash) throw new Error('Stored text does not match its on-chain hash')
      const document = parseReviewDocument(JSON.parse(new TextDecoder().decode(bytes)))
      if (document.entityId !== review.entityId || document.ticketId !== review.ticketId) {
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

function toProfileTotals(profile: {
  id: Hex
  kind: number
  name: string
  totals: readonly { currency: Hex; proofType: number; reviewCount: bigint; reviewed: bigint; volume: bigint }[]
}): ProfileTotals {
  const kind = profile.kind as ProfileKind
  const totals = profile.totals.map(({ currency, proofType, reviewCount, ...amounts }) => ({
    currency: decodeCurrency(currency), proofType: proofType as ProofType, reviewCount: Number(reviewCount), ...amounts,
  }))
  return {
    id: kind === ProfileKind.Registered ? getAddress(slice(profile.id, 12)) : profile.id,
    kind,
    name: profile.name || null,
    reviewCount: totals.reduce((sum, { reviewCount }) => sum + reviewCount, 0),
    totals,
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
