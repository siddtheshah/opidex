import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import type { SigningKey } from '@opidex/protocol'

/** The parts of a made-up receipt that tests change. Everything is invented. */
export interface ReceiptOptions {
  to?: string
  from?: string
  subject?: string
  name?: string
  amount?: string
  date?: string
  number?: string
  seller?: string
  descriptor?: string
  mode?: string
  invoice?: string
  /** Bytes after the plain text, such as the attachments of a real receipt. */
  rest?: number
  /** Changes the body before it is signed. */
  edit?: (body: string) => string
}

/** Stands in for Link, and signs receipts in the layout of a real one. */
export class LocalLink {
  readonly #key = generateKeyPairSync('rsa', { modulusLength: 2048 })

  get signingKey(): SigningKey {
    const n = Buffer.from(this.#key.publicKey.export({ format: 'jwk' }).n!, 'base64url')
    return { domain: 'link.com', modulus: `0x${n.toString('hex')}` }
  }

  receipt(options: ReceiptOptions = {}): string {
    const { to = 'alex@example.com', from = 'Link <notifications@link.com>' } = options
    // A line break in the name cannot reach the subject.
    const { subject = `Your ${(options.name ?? 'Acme').replaceAll('\r\n', ' ')} receipt` } = options
    const body = (options.edit ?? ((text) => text))(receiptBody(options))
    const headers = [['Date', 'Sat, 2 Jan 2027 01:02:03 +0000'], ['From', from], ['Reply-To', from], ['To', to], ['Message-ID', '<1@email.example>'], ['Subject', subject]]
    return this.sign(headers as [string, string][], body)
  }

  sign(headers: [string, string][], body: string, extra = ''): string {
    const bh = createHash('sha256').update(body, 'latin1').digest('base64')
    const names = headers.map(([name]) => name).join(':')
    const field = `v=1; a=rsa-sha256; c=relaxed/simple; ${extra}d=link.com; h=${names}; bh=${bh}; b=`
    const signature = this.signHeader(`${headers.map(([name, value]) => `${name.toLowerCase()}:${value}\r\n`).join('')}dkim-signature:${field}`)
    return `DKIM-Signature: ${field}${signature.toString('base64')}\r\n${headers.map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n${body}`
  }

  signHeader(header: string): Buffer {
    return sign('sha256', Buffer.from(header, 'latin1'), this.#key.privateKey)
  }
}

export function receiptBody(options: ReceiptOptions = {}): string {
  const { name = 'Acme', amount = '$12.34', date = 'January 2, 2027', number = '1234-5678', seller = '1AbCdEfGhIjKlMnO' } = options
  const { descriptor = 'ACME', mode = 'live', invoice = 'ABCDEFGH-0001', rest = 3000 } = options
  const text = [
    name, amount, `View purchase : https://app.link.com/view?pctx=3D${'a'.repeat(150)}`, '', '',
    `You=E2=80=99ll see a charge from LINK=E2=80=8B.=E2=80=8BCOM* ${descriptor} on your statement.`,
    'Date', '', date, '', 'Payment method', '', 'Visa =E2=80=A2=E2=80=A2=E2=80=A2=E2=80=A2 4242', '',
    'Receipt number', '', `${number} (Download) (https://dashboard.stripe.com/receipts/invoices/${'b'.repeat(150)}?s=3Dem)`, '',
    'Invoice number', '', `${invoice} (Download) (https://pay.stripe.com/invoice/acct_${seller}/${mode}_${'c'.repeat(150)}?s=3Dem)`, '',
    'Need support?', '',
  ]
  return [
    '----==_outer', 'Content-Type: multipart/alternative;', ' boundary="--==_inner"', '',
    '----==_inner', 'Content-Type: text/plain;', ' charset=UTF-8', 'Content-Transfer-Encoding: quoted-printable', '',
    ...text.map(softWrap), '----==_inner', 'Content-Type: text/html;', '', `${'x'.repeat(76)}\r\n`.repeat(Math.ceil(rest / 78)) + '----==_outer--', '',
  ].join('\r\n')
}

/** Lines of at most 76 characters, without splitting an encoded character. */
const softWrap = (line: string) => line.match(/(?:=[0-9A-F]{2}|[^=]){1,73}$|(?:=[0-9A-F]{2}|[^=]){1,71}/g)?.join('=\r\n') ?? ''
