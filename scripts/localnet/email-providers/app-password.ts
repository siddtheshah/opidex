import { setTimeout as delay } from 'node:timers/promises'
import { ImapFlow } from 'imapflow'
import { createTransport } from 'nodemailer'
import { readSigningKeys } from './dns-keys.ts'
import type { EmailProvider } from './provider.ts'

interface MailHost {
  host: string
  port: number
  secure: boolean
}

export interface AppPasswordSettings {
  name: string
  domains: readonly string[]
  smtp: MailHost
  imap: MailHost
  /** Names of the signing keys in DNS. Providers change them from time to time. */
  keyNames: readonly string[]
  passwordHelp: string
  timeoutMs?: number
}

/**
 * Nobody can receive mail at this domain, so the provider returns the message inside a failure notice. The mailbox also
 * gets its own copy. Some providers do not sign that one, so either copy may be the signed one.
 */
const UNDELIVERABLE = 'claims@example.com'

/** For providers that let a script sign in with an app password. Outlook.com and free Proton Mail accounts do not. */
export function appPasswordProvider({
  name, domains, smtp, imap, keyNames, passwordHelp, timeoutMs = 120_000,
}: AppPasswordSettings): EmailProvider {
  return {
    name,
    domains,
    signingKeys: (domain) => readSigningKeys(domain, keyNames),
    async sendSigned({ email, password }, subject, log) {
      // App passwords are shown in groups of four, and the spaces are not part of them.
      const auth = { user: email, pass: password.replace(/\s/g, '') }
      const inbox = new ImapFlow({ ...imap, auth, logger: false })
      // Without a listener, a connection that drops would end the process before the error is reported below.
      inbox.on('error', () => {})
      const transport = createTransport({ ...smtp, auth })
      try {
        // Signing in to both first, so that a wrong password sends nothing.
        await signIn('read', inbox.connect(), passwordHelp)
        await signIn('send', transport.verify(), passwordHelp)
        const { uidNext } = await inbox.mailboxOpen('INBOX', { readOnly: true })
        await transport
          .sendMail({ from: email, to: [UNDELIVERABLE, email], subject, text: 'Sent to claim an Opidex profile.' })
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
            if (key && !keyNames.includes(key)) {
              throw new Error(`The mail provider signs with a new key, ${key}. Add it to keyNames of ${name} in scripts/localnet/email-providers`)
            }
            if (key) return message
          }
        }
        throw new Error(`The mail provider did not deliver a signed copy within ${timeoutMs / 1000} seconds. Check the inbox and the spam folder`)
      } finally {
        transport.close()
        inbox.close()
      }
    },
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

async function signIn(action: string, attempt: Promise<unknown>, passwordHelp: string): Promise<void> {
  try {
    await attempt
  } catch (error) {
    const { code, authenticationFailed } = error as { code?: string; authenticationFailed?: boolean }
    if (code === 'EAUTH' || authenticationFailed) throw new Error(`The mail provider refused the sign-in to ${action} mail. ${passwordHelp}`)
    throw new Error(`Could not connect to ${action} mail (${code ?? 'unknown error'}). Check the network and any firewall`)
  }
}
