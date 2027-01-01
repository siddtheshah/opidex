import { createPublicKey } from 'node:crypto'
import { resolveTxt } from 'node:dns/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { SigningKey } from '@opidex/protocol'
import { ImapFlow } from 'imapflow'
import { createTransport } from 'nodemailer'

interface MailHost {
  host: string
  port: number
  secure: boolean
}

export interface MailProvider {
  smtp: MailHost
  imap: MailHost
  /** Names of the signing keys in DNS. Providers change them from time to time. */
  selectors: readonly string[]
  passwordHelp: string
}

/** Providers that let a script sign in with an app password. Outlook.com and free Proton Mail accounts do not. */
export const MAIL_PROVIDERS: Readonly<Record<string, MailProvider>> = {
  'gmail.com': {
    smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
    imap: { host: 'imap.gmail.com', port: 993, secure: true },
    selectors: ['20251104', '20230601'],
    passwordHelp: 'Use an app password from https://myaccount.google.com/apppasswords, not the password of the Google account',
  },
}

export interface MailAccount {
  email: string
  password: string
}

/** A mailbox that sends a message to itself and returns the original that arrives. */
export type SendToSelf = (subject: string) => Promise<string>

type LookUpTxt = (name: string) => Promise<string[][]>

/** Reads the signing keys that a mail provider publishes. Withdrawn keys and keys of other sizes are left out. */
export async function readSigningKeys(domain: string, selectors: readonly string[], lookUp: LookUpTxt = resolveTxt): Promise<SigningKey[]> {
  const found = await Promise.all(
    selectors.map(async (selector): Promise<SigningKey[]> => {
      let records: string[][]
      try {
        records = await lookUp(`${selector}._domainkey.${domain}`)
      } catch (error) {
        if (['ENOTFOUND', 'ENODATA'].includes((error as NodeJS.ErrnoException).code ?? '')) return []
        throw error
      }
      return records.flatMap((parts) => {
        const key = /(?:^|;)\s*p=([^;]*)/.exec(parts.join(''))?.[1]?.replace(/\s/g, '')
        if (!key) return []
        const { n } = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }).export({ format: 'jwk' })
        const modulus = Buffer.from(n ?? '', 'base64url')
        return modulus.length === 256 ? [{ domain, modulus: `0x${modulus.toString('hex')}` as const }] : []
      })
    }),
  )
  const keys = found.flat()
  if (!keys.length) throw new Error(`Found no usable signing key for ${domain} in DNS`)
  return keys
}

/** Signs in to a real mailbox. Nothing here logs, and errors leave out the email and the password. */
export function connectMailbox(account: MailAccount, provider: MailProvider, timeoutMs = 120_000): SendToSelf {
  const auth = { user: account.email, pass: account.password }
  return async (subject) => {
    const inbox = new ImapFlow({ ...provider.imap, auth, logger: false })
    // Without a listener, a connection that drops would end the process before the error is reported below.
    inbox.on('error', () => {})
    const transport = createTransport({ ...provider.smtp, auth })
    try {
      // Signing in to both first, so that a wrong password sends nothing.
      await signIn('read', inbox.connect(), provider)
      await signIn('send', transport.verify(), provider)
      const { uidNext } = await inbox.mailboxOpen('INBOX', { readOnly: true })
      await transport
        .sendMail({ from: account.email, to: account.email, subject, text: 'Sent to claim an Opidex profile.' })
        .catch(({ code, responseCode }: { code?: string; responseCode?: number }) => {
          // The server's own words can repeat the email.
          throw new Error(`The mail provider did not accept the message (${responseCode ?? code ?? 'unknown error'})`)
        })

      for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await delay(2_000)) {
        await inbox.noop()
        // Compared here, because mail servers differ in how they search for a long subject.
        for (const { envelope, uid } of await inbox.fetchAll(`${uidNext}:*`, { envelope: true }, { uid: true })) {
          if (envelope?.subject?.replace(/\s+/g, ' ') !== subject) continue
          const message = await inbox.fetchOne(String(uid), { source: true }, { uid: true })
          if (message && message.source) return message.source.toString()
        }
      }
      throw new Error(`The message did not arrive in the inbox within ${timeoutMs / 1000} seconds. Check the spam folder`)
    } finally {
      transport.close()
      inbox.close()
    }
  }
}

async function signIn(action: string, attempt: Promise<unknown>, { passwordHelp }: MailProvider): Promise<void> {
  try {
    await attempt
  } catch (error) {
    const { code, authenticationFailed } = error as { code?: string; authenticationFailed?: boolean }
    if (code === 'EAUTH' || authenticationFailed) throw new Error(`The mail provider refused the sign-in to ${action} mail. ${passwordHelp}`)
    throw new Error(`Could not connect to ${action} mail (${code ?? 'unknown error'}). Check the network and any firewall`)
  }
}
