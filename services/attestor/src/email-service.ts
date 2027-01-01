import { randomBytes } from 'node:crypto'
import { AttestorError, attestationDomain, attestationTypes, blindEmail, normalizeEmail, type EmailBinding } from '@opidex/protocol'
import { bytesToHex, isHex, type Address, type Hex, type LocalAccount } from 'viem'
import type { EmailHasher } from './email-hasher.ts'
import { requireBytes32, requireObject } from './requests.ts'
import type { EmailProfileRelay } from './types.ts'

export interface EmailProfileOptions {
  signer: LocalAccount
  chainId: number
  contract: Address
  emailId: EmailHasher
  relay: EmailProfileRelay
}

/** Opens and claims profiles for email accounts. Emails are never stored, logged or put on-chain. */
export class EmailProfileService {
  readonly #signer: LocalAccount
  readonly #domain: ReturnType<typeof attestationDomain>
  readonly #emailId: EmailHasher
  readonly #relay: EmailProfileRelay

  constructor({ signer, chainId, contract, emailId, relay }: EmailProfileOptions) {
    this.#signer = signer
    this.#domain = attestationDomain(chainId, contract)
    this.#emailId = emailId
    this.#relay = relay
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

  /**
   * States which email ID belongs to a blinded email, so the contract can match a proof to a profile. Anyone may ask.
   * It is useless without a message from that email account.
   */
  async bind(input: unknown): Promise<EmailBinding> {
    const email = requireEmail(requireObject(input).email)
    const emailId = this.#emailId(email)
    const blinding = bytesToHex(randomBytes(32))
    const blindedEmail = blindEmail(email, blinding)
    const signature = await this.#signer.signTypedData({
      domain: this.#domain,
      types: attestationTypes,
      primaryType: 'EmailBinding',
      message: { emailId, blindedEmail },
    })
    return { emailId, email, blinding, blindedEmail, signature }
  }

  /** Relays a claim. The contract checks the proof, and the attestor sees neither the message nor the claimant. */
  async claim(input: unknown): Promise<{ emailId: Hex }> {
    const body = requireObject(input)
    const claim = requireObject(body.claim)
    const emailId = requireBytes32(claim.emailId, 'emailId')
    await this.#relay.claim(
      {
        emailId,
        commitment: requireBytes32(claim.commitment, 'commitment'),
        claimNumber: requireInteger(claim.claimNumber, 'claimNumber'),
        anchorBlock: requireInteger(claim.anchorBlock, 'anchorBlock'),
        blindedEmail: requireBytes32(claim.blindedEmail, 'blindedEmail'),
      },
      requireHex(body.signature, 'signature'),
      requireHex(body.proof, 'proof'),
    )
    return { emailId }
  }

  /** Ends a claim. The contract checks the release key, so this needs no attestation. */
  async release(input: unknown): Promise<{ emailId: Hex }> {
    const body = requireObject(input)
    const emailId = requireBytes32(body.emailId, 'emailId')
    const ownerHash = requireBytes32(body.ownerHash, 'ownerHash')
    await this.#relay.release(emailId, ownerHash, requireBytes32(body.releaseKey, 'releaseKey'))
    return { emailId }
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

function requireInteger(value: unknown, field: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(value)) {
    throw new AttestorError('INVALID_REQUEST', `${field} must be a decimal string`)
  }
  return BigInt(value)
}

function requireHex(value: unknown, field: string): Hex {
  if (!isHex(value) || value.length % 2) throw new AttestorError('INVALID_REQUEST', `${field} must be hex bytes`)
  return value
}
