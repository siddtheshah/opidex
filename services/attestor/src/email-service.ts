import { randomBytes } from 'node:crypto'
import { attestationDomain, attestationTypes, blindEmail, type EmailBinding } from '@opidex/protocol'
import { bytesToHex, type Address, type Hex, type LocalAccount } from 'viem'
import type { EmailHasher } from './email-hasher.ts'
import { requireEmail, requireObject } from './requests.ts'
import type { EmailProfileRelay } from './types.ts'

export interface EmailProfileOptions {
  signer: LocalAccount
  chainId: number
  contract: Address
  emailId: EmailHasher
  relay: EmailProfileRelay
}

/** Opens profiles for email accounts, and helps to claim them. Emails are never stored, logged or put on-chain. */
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

}
