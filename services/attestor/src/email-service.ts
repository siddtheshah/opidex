import { createHmac } from 'node:crypto'
import { AttestorError, attestationDomain, attestationTypes, normalizeEmail } from '@opidex/protocol'
import type { Address, Hex, LocalAccount } from 'viem'
import { ATTESTATION_LIFETIME_SECONDS, requireBytes32, requireObject } from './requests.ts'
import type { EmailProfileRelay, MailboxVerifier, SignedEmailClaim } from './types.ts'

export interface EmailProfileOptions {
  signer: LocalAccount
  chainId: number
  contract: Address
  /** Secret 32-byte key behind every email profile ID. Losing it orphans all of them; leaking it lets anyone test guesses. */
  hashKey: Uint8Array
  verifier: MailboxVerifier
  relay: EmailProfileRelay
  now?: () => number
}

/** Opens and claims profiles for email accounts. Emails are never stored, logged or put on-chain. */
export class EmailProfileService {
  readonly #signer: LocalAccount
  readonly #domain: ReturnType<typeof attestationDomain>
  readonly #hashKey: Uint8Array
  readonly #verifier: MailboxVerifier
  readonly #relay: EmailProfileRelay
  readonly #now: () => number

  constructor({ signer, chainId, contract, hashKey, verifier, relay, now = Date.now }: EmailProfileOptions) {
    if (hashKey.length !== 32) throw new Error('The email hash key must be 32 bytes')
    this.#signer = signer
    this.#domain = attestationDomain(chainId, contract)
    this.#hashKey = hashKey
    this.#verifier = verifier
    this.#relay = relay
    this.#now = now
  }

  async lookUp(input: unknown): Promise<{ emailId: Hex }> {
    return { emailId: this.#emailId(requireEmail(requireObject(input).email)) }
  }

  /** Anyone may open a profile for any email account. It starts unclaimed. */
  async open(input: unknown): Promise<{ emailId: Hex }> {
    const emailId = this.#emailId(requireEmail(requireObject(input).email))
    const signature = await this.#signer.signTypedData({
      domain: this.#domain,
      types: attestationTypes,
      primaryType: 'EmailProfile',
      message: { emailId },
    })
    await this.#relay.open(emailId, signature)
    return { emailId }
  }

  /** Links an email account to a hidden owner once its mailbox is proven. The attestor sees only the commitment. */
  async claim(input: unknown): Promise<{ emailId: Hex }> {
    const body = requireObject(input)
    const email = requireEmail(body.email)
    const commitment = requireBytes32(body.commitment, 'commitment')
    if (typeof body.claimNumber !== 'string' || !/^[1-9]\d{0,17}$/.test(body.claimNumber)) {
      throw new AttestorError('INVALID_REQUEST', 'claimNumber must be a positive decimal string')
    }
    if (!(await this.#verifier.verify(email, commitment, body.evidence))) {
      throw new AttestorError('EMAIL_NOT_VERIFIED', 'This does not prove that you control the email account')
    }
    const claim: SignedEmailClaim = {
      emailId: this.#emailId(email),
      commitment,
      claimNumber: BigInt(body.claimNumber),
      proofType: this.#verifier.proofType,
      expiresAt: BigInt(Math.floor(this.#now() / 1000) + ATTESTATION_LIFETIME_SECONDS),
    }
    const signature = await this.#signer.signTypedData({
      domain: this.#domain,
      types: attestationTypes,
      primaryType: 'EmailClaim',
      message: claim,
    })
    await this.#relay.claim(claim, signature)
    return { emailId: claim.emailId }
  }

  /** Ends a claim. The contract checks the release key, so this needs no attestation. */
  async release(input: unknown): Promise<{ emailId: Hex }> {
    const body = requireObject(input)
    const emailId = requireBytes32(body.emailId, 'emailId')
    const ownerHash = requireBytes32(body.ownerHash, 'ownerHash')
    await this.#relay.release(emailId, ownerHash, requireBytes32(body.releaseKey, 'releaseKey'))
    return { emailId }
  }

  #emailId(email: string): Hex {
    return `0x${createHmac('sha256', this.#hashKey).update(`opidex:email:${email}`).digest('hex')}`
  }
}

function requireEmail(value: unknown): string {
  if (typeof value !== 'string') throw new AttestorError('INVALID_REQUEST', 'email is required')
  try {
    return normalizeEmail(value)
  } catch (error) {
    throw new AttestorError('INVALID_REQUEST', (error as Error).message)
  }
}
