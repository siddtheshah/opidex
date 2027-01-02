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
  /** What the link to the invoice holds in base64. */
  link?: string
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
    return this.#email(options, `Your ${inSubject(options)} receipt`, receiptBody)
  }

  refund(options: ReceiptOptions = {}): string {
    return this.#email(options, `Your refund from ${inSubject(options)} #${options.number ?? '8765-4321'}`, refundBody)
  }

  #email(options: ReceiptOptions, usualSubject: string, makeBody: (options: ReceiptOptions) => string): string {
    const { to = 'alex@example.com', from = 'Link <notifications@link.com>', subject = usualSubject } = options
    const body = (options.edit ?? ((text) => text))(makeBody(options))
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

/** A line break in the name cannot reach the subject. */
const inSubject = ({ name = 'Acme' }: ReceiptOptions) => name.replaceAll('\r\n', ' ')

export const INVOICE_ID = 'AbCdEfGhIjKlMnOpQrStUvWxYz01234'

/** The end of a link to an invoice. Its last part changes with every email. */
export function invoiceLink({ seller = '1AbCdEfGhIjKlMnO', mode = 'live', link }: ReceiptOptions, changing = '123456789'): string {
  const content = Buffer.from(link ?? `acct_${seller},_${INVOICE_ID},${changing}`.padEnd(75, '\xff'), 'latin1')
  return `https://pay.stripe.com/invoice/acct_${seller}/${mode}_${content.toString('base64url')}/pdf?s=`
}

export function receiptBody(options: ReceiptOptions = {}): string {
  const { name = 'Acme', amount = '$12.34', date = 'January 2, 2027', number = '1234-5678' } = options
  const { descriptor = 'ACME', invoice = 'ABCDEFGH-0001', rest = 3000 } = options
  const text = [
    name, amount, `View purchase : https://app.link.com/view?pctx=3D${'a'.repeat(150)}`, '', '',
    `You=E2=80=99ll see a charge from LINK=E2=80=8B.=E2=80=8BCOM* ${descriptor} on your statement.`,
    'Date', '', date, '', 'Payment method', '', 'Visa =E2=80=A2=E2=80=A2=E2=80=A2=E2=80=A2 4242', '',
    'Receipt number', '', `${number} (Download) (https://dashboard.stripe.com/receipts/invoices/${'b'.repeat(150)}?s=3Dem)`, '',
    'Invoice number', '', `${invoice} (Download) (${invoiceLink(options)}3Dem)`, '',
    'Need support?', '',
  ]
  return wrap(text.map(softWrap), 'quoted-printable', rest)
}

export function refundBody(options: ReceiptOptions = {}): string {
  const { name = 'Acme', amount = '$12.34', date = 'January 5, 2027', number = '8765-4321', invoice = 'ABCDEFGH-0001', rest = 3000 } = options
  const link = `Download receipt (https://dashboard.stripe.com/receipts/invoices/${'b'.repeat(150)}?s=em)`
  const illustration = '(invoice illustration [https://stripe-images.s3.amazonaws.com/emails/invoices_invoice_illustration.png])'
  const text = [
    'Link (https://app.link.com)', '', 'Link', '',
    `Refund from ${name} ${amount} Refunded on ${date} ${illustration} Download invoice (${invoiceLink(options, '987654321')}em) ${link} ` +
      `Receipt number ${number} Invoice number ${invoice} Refunded to - 4242`, '',
    `Receipt #${number} Things Qty 1 $12.34 Total $12.34 Amount paid $12.34 Total refunded without credit note ${amount} ${link}`, '',
    'Sold through    logo (https://support.link.com/topics/sold-through-link)', '', 'z'.repeat(900),
  ]
  return wrap(text, '7bit', rest)
}

const wrap = (text: string[], encoding: string, rest: number) =>
  [
    '----==_outer', 'Content-Type: multipart/alternative;', ' boundary="--==_inner"', '',
    '----==_inner', 'Content-Type: text/plain;', ' charset=UTF-8', `Content-Transfer-Encoding: ${encoding}`, '',
    ...text, '----==_inner', 'Content-Type: text/html;', '', `${'x'.repeat(76)}\r\n`.repeat(Math.ceil(rest / 78)) + '----==_outer--', '',
  ].join('\r\n')

/** Lines of at most 76 characters, without splitting an encoded character. */
const softWrap = (line: string) => line.match(/(?:=[0-9A-F]{2}|[^=]){1,73}$|(?:=[0-9A-F]{2}|[^=]){1,71}/g)?.join('=\r\n') ?? ''
