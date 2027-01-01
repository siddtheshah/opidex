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
    selectors: ['20260707', '20251104'],
    passwordHelp: 'Use an app password from https://myaccount.google.com/apppasswords, not the password of the Google account',
  },
}

export interface MailAccount {
  email: string
  password: string
}

/** Sends a message with this subject from a real mailbox, and returns the original with the provider's signature. */
export type SendSigned = (subject: string) => Promise<string>

/**
 * Nobody can receive mail at this domain, so the provider returns the message inside a failure notice. The mailbox also
 * gets its own copy. Gmail does not sign a message that goes only to its sender, so either copy may be the signed one.
 */
const UNDELIVERABLE = 'claims@example.com'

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
export function connectMailbox(account: MailAccount, provider: MailProvider, log: (line: string) => void, timeoutMs = 120_000): SendSigned {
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
        .sendMail({ from: account.email, to: [UNDELIVERABLE, account.email], subject, text: 'Sent to claim an Opidex profile.' })
        .catch(({ code, responseCode }: { code?: string; responseCode?: number }) => {
          // The server's own words can repeat the email.
          throw new Error(`The mail provider did not accept the message (${responseCode ?? code ?? 'unknown error'})`)
        })

      const seen = new Set<number>()
      for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await delay(2_000)) {
        await inbox.noop()
        const arrived = await inbox.fetchAll(`${uidNext}:*`, { source: true }, { uid: true })
        for (const { uid, source } of arrived) {
          if (!source || seen.has(uid)) continue
          const returned = returnedMessage(source.toString())
          const message = returned ?? source.toString()
          if (uid < uidNext || !message.includes(subject.split(' ').at(-1)!)) continue
          seen.add(uid)
          const key = signingKeyName(message)
          log(`  The ${returned === null ? 'copy in the inbox' : 'copy in the failure notice'} is ${key ? `signed with key ${key}` : 'not signed'}`)
          if (key && !provider.selectors.includes(key)) {
            throw new Error(`The mail provider signs with a new key, ${key}. Add it to MAIL_PROVIDERS in scripts/localnet/real-mail.ts`)
          }
          if (key) return message
        }
      }
      throw new Error(`The mail provider did not deliver a signed copy within ${timeoutMs / 1000} seconds. Check the inbox and the spam folder`)
    } finally {
      transport.close()
      inbox.close()
    }
  }
}

/** The name in DNS of the key that signed a message, or null if it is not signed. */
export function signingKeyName(message: string): string | null {
  const head = message.split(/\r?\n\r?\n/, 1)[0]!.replace(/\r?\n[ \t]+/g, ' ')
  return /^DKIM-Signature:(?:.*;)?\s*s=\s*([^;\s]+)/im.exec(head)?.[1] ?? null
}

/** Takes the original out of a failure notice (RFC 3462). Providers return all of it, or only its headers. */
export function returnedMessage(notice: string): string | null {
  const lines = notice.split(/\r?\n/)
  const part = lines.findIndex((line) => /^Content-Type:\s*(message\/rfc822|text\/rfc822-headers)\b/i.test(line))
  if (part < 0) return null
  const start = lines.indexOf('', part) + 1
  // The part ends at the boundary of whichever multipart holds it.
  const boundaries = [...lines.slice(0, part).join('\n').matchAll(/boundary="?([^"\s;]+)/gi)].map(([, name]) => `--${name}`)
  const length = lines.slice(start).findIndex((line) => boundaries.some((boundary) => line.startsWith(boundary)))
  return lines.slice(start, length < 0 ? undefined : start + length).join('\r\n')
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
