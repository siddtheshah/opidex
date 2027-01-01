import type { SigningKey } from '@opidex/protocol'

/**
 * A real mail provider whose mailboxes can claim a profile. Everything that differs between providers belongs behind
 * this. To add one, write it next to gmail.ts and list it in index.ts.
 */
export interface EmailProvider {
  readonly name: string
  /** What comes after the @ in its emails. */
  readonly domains: readonly string[]
  /** The public keys that it signs with now, for one of its domains. The localnet trusts exactly these. */
  signingKeys(domain: string): Promise<SigningKey[]>
  /**
   * Sends a message with this subject from a mailbox, and returns the original of a copy that the provider signed.
   * Neither `log` nor an error may contain the email or the password.
   */
  sendSigned(account: MailAccount, subject: string, log: Log): Promise<string>
}

export interface MailAccount {
  email: string
  password: string
}

export type Log = (line: string) => void
