import { generateKeyPair, type KeyObject } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { json } from 'node:stream/consumers'
import { promisify } from 'node:util'
import type { SigningKey } from '@opidex/protocol'
import { createTransport } from 'nodemailer'

export interface Mailbox {
  email: string
  password: string
}

export interface OutgoingMessage {
  /** The mailbox that sends it, and the password of that mailbox. */
  from: string
  password: string
  subject: string
}

/**
 * Stands in for the mail providers of the localnet mailboxes. It has its own signing key for each domain, and signs
 * what a mailbox sends as a real provider does. Nothing leaves this computer.
 */
export class LocalMail {
  readonly #mailboxes: readonly Mailbox[]
  readonly #keys: ReadonlyMap<string, KeyObject>

  private constructor(mailboxes: readonly Mailbox[], keys: ReadonlyMap<string, KeyObject>) {
    this.#mailboxes = mailboxes
    this.#keys = keys
  }

  static async start(mailboxes: readonly Mailbox[]): Promise<LocalMail> {
    const domains = [...new Set(mailboxes.map(({ email }) => domainOf(email)))]
    const pairs = await Promise.all(domains.map(() => promisify(generateKeyPair)('rsa', { modulusLength: 2048 })))
    return new LocalMail(mailboxes, new Map(domains.map((domain, index) => [domain, pairs[index]!.privateKey])))
  }

  /** Real providers publish these in DNS. */
  get signingKeys(): SigningKey[] {
    return [...this.#keys].map(([domain, key]) => ({
      domain,
      modulus: `0x${Buffer.from(key.export({ format: 'jwk' }).n!, 'base64url').toString('hex')}`,
    }))
  }

  /** Returns the message as it arrives in another mailbox, or null if the password is wrong. */
  async send({ from, password, subject }: OutgoingMessage): Promise<string | null> {
    const mailbox = this.#mailboxes.find(({ email }) => email === from)
    if (!mailbox || mailbox.password !== password) return null
    return this.sign(from, { subject })
  }

  /** Signs any message for a sender at one of the domains. */
  async sign(from: string, { subject, name = '' }: { subject: string; name?: string }): Promise<string> {
    const domainName = domainOf(from)
    const privateKey = this.#keys.get(domainName)!.export({ type: 'pkcs8', format: 'pem' }).toString()
    const transport = createTransport({ streamTransport: true, buffer: true, newline: 'windows' })
    const { message } = await transport.sendMail({
      from: { name, address: from },
      to: 'claims@opidex.example',
      subject,
      text: 'Sent to claim an Opidex profile.',
      dkim: { domainName, keySelector: 'localnet', privateKey },
    })
    return message.toString()
  }
}

/** The mailboxes' "send" button, for the web app. */
export function createMailServer(mail: LocalMail): Server {
  return createServer(async (request, response) => {
    const reply = (status: number, body: object) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (request.method !== 'POST' || request.url !== '/send') return reply(404, { error: 'Unknown route' })
    // Requiring JSON makes browsers preflight cross-origin calls, which this server never approves.
    if (!request.headers['content-type']?.startsWith('application/json')) return reply(415, { error: 'Send JSON' })
    try {
      const { from, password, subject } = (await json(request)) as Partial<OutgoingMessage>
      const message = await mail.send({ from: `${from}`, password: `${password}`, subject: `${subject}` })
      if (message === null) return reply(401, { error: 'Wrong password for this localnet mailbox' })
      return reply(200, { message })
    } catch {
      return reply(400, { error: 'The localnet mailbox could not send this message' })
    }
  })
}

const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1)
