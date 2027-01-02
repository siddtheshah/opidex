import { findEmail, findField, firstSignature, splitMessage, type SignedHeader } from './message.ts'

/** What a receipt says about its payment. */
export interface ReceiptPayment {
  /** The Stripe merchant ID without "acct_". */
  sellerId: string
  /** As in the email, so characters outside ASCII are still quoted-printable. The seller chooses it. */
  sellerName: string
  receiptNumber: string
  /** In hundredths. The receipt says only "$", which does not name the currency. */
  amount: bigint
  /** The day of the payment, as the number 20270131. */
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
  payment: ReceiptPayment
}

export const LINK_DOMAIN = 'link.com'
/** How much of the body the receipt circuit reads. */
export const HEAD = 2048

/** Reads the raw original of a receipt sold through Link. It checks the format, not the signature. */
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
  const payment = readPayment(body)
  const subject = findField(header, 'subject:')
  if (header.slice(subject.index + 8, subject.index + 8 + subject.length) !== `Your ${payment.sellerName} receipt`) {
    throw new Error("The seller's name in this receipt is not the one in its subject. Names with letters outside ASCII are not supported yet")
  }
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
    payment,
  }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** The layout of the plain text part. The receipt circuit checks the same lines. */
const LAYOUT = new RegExp(
  [
    '[^\\r\\n]*', 'Content-Type: multipart/alternative;', '[^\\r\\n]*', '[^\\r\\n]*', '[^\\r\\n]*',
    'Content-Type: text/plain;', ' charset=UTF-8', 'Content-Transfer-Encoding: quoted-printable', '',
    '(?<name>[^\\r\\n]{1,186})', '\\$(?<amount>\\d{1,3}(?:,\\d{3}){0,2}\\.\\d{2})', 'View purchase : https://[^\\r\\n]*', '', '',
    'You=E2=80=99ll see a charge from LINK=E2=80=8B\\.=E2=80=8BCOM\\* [^\\r\\n]*',
    'Date', '', `(?<month>${MONTHS.join('|')}) (?<day>\\d{1,2}), (?<year>\\d{4})`, '',
    'Payment method', '', '[^\\r\\n]*', '',
    'Receipt number', '', '(?<receipt>\\d{4}-\\d{4}) \\(Download\\) \\(https://dashboard\\.stripe\\.com/receipts/invoices/[^\\r\\n]*', '',
    'Invoice number', '', '[^ \\r\\n]{1,40} \\(Download\\) \\(https://pay\\.stripe\\.com/invoice/acct_(?<seller>[0-9A-Za-z]{1,31})/live_',
  ].join('\\r\\n'),
  'y',
)

function readPayment(body: string): ReceiptPayment {
  if (body.length < HEAD) throw new Error('This receipt is too short')
  LAYOUT.lastIndex = 0
  const { name, amount, month, day, year, receipt, seller } = LAYOUT.exec(body.slice(0, HEAD).replaceAll('=\r\n', ''))?.groups ?? {}
  if (!seller) throw new Error('This receipt has a layout that is not supported yet. Only English receipts for a live payment in "$" are')
  const payment = {
    sellerId: seller,
    sellerName: name!,
    receiptNumber: receipt!,
    amount: BigInt(amount!.replace(/[,.]/g, '')),
    date: (Number(year) * 100 + MONTHS.indexOf(month!) + 1) * 100 + Number(day),
  }
  if (payment.amount === 0n) throw new Error('Nothing was paid on this receipt')
  return payment
}
