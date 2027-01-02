import { findEmail, findField, firstSignature, splitMessage, type SignedHeader } from './message.ts'

/** What a receipt says about a payment or a refund. */
export interface ReceiptDetails {
  kind: 'payment' | 'refund'
  /** The Stripe merchant ID without "acct_". */
  sellerId: string
  /** As in the email, so characters outside ASCII are still quoted-printable. The seller chooses it. */
  sellerName: string
  /** A refund has its own. */
  receiptNumber: string
  /** The code of the invoice in its link. A payment and its refund shared it in the one pair examined. */
  invoiceId: string
  /** In hundredths. The receipt says only "$", which does not name the currency. */
  amount: bigint
  /** The day of the payment or refund, as the number 20270131. */
  date: number
}

/** A receipt whose parts are ready for the proof. */
export interface SignedReceipt {
  header: string
  signature: bigint
  /** The body exactly as Link hashed it. One character per byte. */
  body: string
  /** Lowercase email of the customer. */
  email: string
  emailIndex: number
  toField: { index: number; length: number }
  fromIndex: number
  subjectIndex: number
  signatureIndex: number
  bodyHashIndex: number
  details: ReceiptDetails
}

export const LINK_DOMAIN = 'link.com'
/** How much of the body the receipt circuit reads. */
export const HEAD = 2048

/**
 * Whether a refund returns everything that was paid on its invoice. It says nothing about who signed either one, or
 * whether the refund was already used for another payment on the same invoice.
 */
export function isFullRefund(refund: ReceiptDetails, payment: ReceiptDetails): boolean {
  return refund.kind === 'refund' && payment.kind === 'payment' && refund.sellerId === payment.sellerId &&
    refund.invoiceId === payment.invoiceId && refund.amount === payment.amount
}

/** Reads the raw original of a payment receipt or refund for a sale through Link. It checks the format, not the signature. */
export function parseReceipt(raw: string): SignedReceipt {
  const { fields, body } = splitMessage(raw)
  return firstSignature(fields, (signed) => readReceipt(signed, body))
}

function readReceipt({ header, signature, signer, tags }: SignedHeader, body: string): SignedReceipt {
  const from = findField(header, 'from:')
  const sender = header.slice(from.index, from.index + 5 + from.length)
  if (signer !== LINK_DOMAIN || sender !== 'from:Link <notifications@link.com>') {
    throw new Error('This is not a receipt from Link. Other receipts are not supported yet')
  }
  if ((tags.get('c')?.split('/')[1] ?? 'simple') !== 'simple') throw new Error('This receipt uses a body format that is not supported yet')
  const to = findEmail(header, 'to:')
  if (!to) throw new Error('This receipt was not sent to exactly one email')
  if (to.email.includes('+')) throw new Error('This receipt was sent to a tagged email, which is not supported yet')
  const subject = findField(header, 'subject:')
  const details = readDetails(body, header.slice(subject.index + 8, subject.index + 8 + subject.length))
  const signatureIndex = findField(header, 'dkim-signature:').index
  const bodyHashIndex = header.indexOf('; bh=', signatureIndex)
  if (bodyHashIndex < 0) throw new Error('The signature of this receipt does not cover its text')
  return {
    header,
    signature,
    // RFC 6376, section 3.4.3: the body ends with exactly one line break.
    body: body.replace(/(?:\r\n)*$/, '\r\n'),
    email: to.email,
    emailIndex: to.emailIndex,
    toField: to.field,
    fromIndex: from.index,
    subjectIndex: subject.index,
    signatureIndex,
    bodyHashIndex,
    details,
  }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const AMOUNT = '\\$(?<amount>\\d{1,3}(?:,\\d{3}){0,2}\\.\\d{2})'
const DATE = `(?<month>${MONTHS.join('|')}) (?<day>\\d{1,2}), (?<year>\\d{4})`
const INVOICE_LINK = 'https://pay\\.stripe\\.com/invoice/acct_(?<seller>[0-9A-Za-z]{1,31})/live_(?<link>[\\w-]+)'
const textPart = (encoding: string, lines: readonly string[]) =>
  new RegExp(
    [
      '^[^\\r\\n]*', 'Content-Type: multipart/alternative;', '[^\\r\\n]*', '[^\\r\\n]*', '[^\\r\\n]*',
      'Content-Type: text/plain;', ' charset=UTF-8', `Content-Transfer-Encoding: ${encoding}`, '', ...lines,
    ].join('\\r\\n'),
  )

/** The layouts of the plain text part. The receipt and refund circuits check the same lines. */
const PAYMENT = textPart('quoted-printable', [
  '(?<name>[^\\r\\n]{1,186})', AMOUNT, 'View purchase : https://[^\\r\\n]*', '', '',
  'You=E2=80=99ll see a charge from LINK=E2=80=8B\\.=E2=80=8BCOM\\* [^\\r\\n]*',
  'Date', '', DATE, '',
  'Payment method', '', '[^\\r\\n]*', '',
  'Receipt number', '', '(?<receipt>\\d{4}-\\d{4}) \\(Download\\) \\(https://dashboard\\.stripe\\.com/receipts/invoices/[^\\r\\n]*', '',
  'Invoice number', '', `[^ \\r\\n]{1,40} \\(Download\\) \\(${INVOICE_LINK}`,
])
const REFUND_SUBJECT = /^Your refund from (?<name>.{1,186}) #(?<receipt>\d{4}-\d{4})$/
const REFUND_START = textPart('7bit', ['Link \\(https://app\\.link\\.com\\)', '', 'Link', '', 'Refund from '])
/** What follows the seller's name. The name is taken from the subject, so that it cannot imitate this part. */
const REFUND_END = new RegExp(
  `^ ${AMOUNT} Refunded on ${DATE} \\(invoice illustration \\[https://stripe-images\\.s3\\.amazonaws\\.com/emails/invoices_invoice_illustration\\.png\\]\\) ` +
  `Download invoice \\(${INVOICE_LINK}`,
)

const WRONG_NAME = "The seller's name in this receipt is not the one in its subject. Names with letters outside ASCII are not supported yet"

function readDetails(body: string, subject: string): ReceiptDetails {
  if (body.length < HEAD) throw new Error('This receipt is too short')
  const head = body.slice(0, HEAD)
  const payment = PAYMENT.exec(head.replaceAll('=\r\n', ''))?.groups
  if (payment) {
    if (subject !== `Your ${payment.name} receipt`) throw new Error(WRONG_NAME)
    return toDetails('payment', payment)
  }
  const start = REFUND_START.exec(head)?.[0]
  if (start === undefined) throw new Error('This receipt has a layout that is not supported yet. Only English receipts and refunds for a live payment in "$" are')
  const { name = '', receipt } = REFUND_SUBJECT.exec(subject)?.groups ?? {}
  if (!name || !head.startsWith(name, start.length)) throw new Error(WRONG_NAME)
  const refund = REFUND_END.exec(head.slice(start.length + name.length))?.groups
  if (!refund) throw new Error('This refund has a layout that is not supported yet. Only English refunds of a live payment in "$" are')
  return toDetails('refund', { ...refund, name, receipt })
}

function toDetails(kind: ReceiptDetails['kind'], groups: Record<string, string | undefined>): ReceiptDetails {
  const { name, amount, month, day, year, receipt, seller, link } = groups as Record<string, string>
  const details: ReceiptDetails = {
    kind,
    sellerId: seller!,
    sellerName: name!,
    receiptNumber: receipt!,
    invoiceId: readInvoiceId(link!, seller!),
    amount: BigInt(amount!.replace(/[,.]/g, '')),
    date: (Number(year) * 100 + MONTHS.indexOf(month!) + 1) * 100 + Number(day),
  }
  if (details.amount === 0n) throw new Error('The amount on this receipt is zero')
  return details
}

/** The link holds base64 for the merchant ID, the invoice and a part that changes with every email. */
function readInvoiceId(link: string, sellerId: string): string {
  const [merchant, invoice, rest] = atob(link.slice(0, Math.floor(link.length / 4) * 4).replaceAll('-', '+').replaceAll('_', '/')).split(',')
  if (merchant !== `acct_${sellerId}` || rest === undefined || !/^_[0-9A-Za-z]{31}$/.test(invoice!)) {
    throw new Error('The link to the invoice has a format that is not supported yet')
  }
  return invoice!.slice(1)
}
