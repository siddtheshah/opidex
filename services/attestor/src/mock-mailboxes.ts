import { EmailProofType, normalizeEmail } from '@opidex/protocol'
import type { Hex } from 'viem'
import type { MailboxVerifier } from './types.ts'

export interface MockMailbox {
  address: string
  accessCode: string
}

/** Stands in for a real mailbox: knowing its access code counts as control. Claims it backs are labeled as mocked. */
export class MockMailboxVerifier implements MailboxVerifier {
  readonly proofType = EmailProofType.MockMailbox
  readonly #codes: ReadonlyMap<string, string>

  constructor(mailboxes: readonly MockMailbox[]) {
    for (const { address, accessCode } of mailboxes) {
      if (normalizeEmail(address) !== address) throw new Error('Mock mailbox addresses must be lowercase and untagged')
      if (!accessCode) throw new Error('Every mock mailbox needs an access code')
    }
    this.#codes = new Map(mailboxes.map(({ address, accessCode }) => [address, accessCode]))
    if (this.#codes.size !== mailboxes.length) throw new Error('Duplicate mock mailbox')
  }

  async verify(address: string, _claim: Hex, evidence: unknown): Promise<boolean> {
    const code = this.#codes.get(address)
    return code !== undefined && typeof evidence === 'string' && evidence.trim() === code
  }
}
