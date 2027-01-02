import { CLAIM_SUBJECT } from '@opidex/protocol'
import { bytesToHex, hexToBigInt, type Hex } from 'viem'

/** A message whose headers are ready for the proof. */
export interface SignedMessage {
  /** The signed headers after relaxed canonicalization, exactly as the mail provider hashed them. One character per byte. */
  header: string
  signature: bigint
  /** Lowercase email of the sender, and where it is in `header`. */
  from: string
  fromField: { index: number; length: number }
  emailIndex: number
  subjectIndex: number
  claimCode: Hex
}

/** Reads a raw message, as saved by "Show original" or an .eml download. It checks the format, not the signature. */
export function parseSignedMessage(raw: string): SignedMessage {
  const { fields } = splitMessage(raw)
  return firstSignature(fields, (signed) => readClaim(signed))
}

interface Field {
  name: string
  value: string
}

/** One signature with the headers that it covers. */
export interface SignedHeader {
  header: string
  signature: bigint
  /** The domain that signed. */
  signer: string
  /** The parts of the signature field, such as `bh`. */
  tags: ReadonlyMap<string, string>
}

/** Splits a raw message into bytes with one character each, because signatures cover bytes and positions count them. */
export function splitMessage(raw: string): { fields: Field[]; body: string } {
  const text = Array.from(new TextEncoder().encode(raw.trimStart().replace(/\r?\n/g, '\r\n')), (byte) => String.fromCharCode(byte)).join('')
  const end = text.indexOf('\r\n\r\n')
  const head = end < 0 ? text : text.slice(0, end)
  // A line that starts with a space continues the field before it.
  const fields = head.split(/\r\n(?![ \t])/).map((line) => {
    const colon = line.indexOf(':')
    return { name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1) }
  })
  return { fields, body: end < 0 ? '' : text.slice(end + 4) }
}

/** Returns what `read` makes of the first signature that it accepts. Forwarding services add signatures of their own. */
export function firstSignature<T>(fields: readonly Field[], read: (signed: SignedHeader) => T): T {
  const reasons: string[] = []
  for (const field of fields.filter(({ name }) => name === 'dkim-signature')) {
    try {
      return read(readSignature(fields, field))
    } catch (error) {
      reasons.push((error as Error).message)
    }
  }
  // The sender's own provider signs first, so its signature is the lowest one.
  throw new Error(reasons.at(-1) ?? 'This message has no signature from its mail provider. Send it to another mailbox and use the copy that arrives there')
}

function readSignature(fields: readonly Field[], signatureField: Field): SignedHeader {
  const tags = new Map(
    signatureField.value.split(';').map((tag) => {
      const [name = '', ...value] = tag.split('=')
      return [name.trim(), value.join('=').replace(/\s/g, '')] as const
    }),
  )
  if (tags.get('a') !== 'rsa-sha256') throw new Error('This message uses a kind of signature that is not supported yet')
  if (tags.get('c')?.split('/')[0] !== 'relaxed') throw new Error('This message uses a header format that is not supported yet')

  // RFC 6376: a name that is listed twice means the last field first, then the one above it.
  const remaining = [...fields]
  const signed: string[] = []
  for (const name of (tags.get('h') ?? '').toLowerCase().split(':')) {
    const index = remaining.findLastIndex((field) => field.name === name)
    if (index >= 0) signed.push(canonicalize(remaining.splice(index, 1)[0]!) + '\r\n')
  }
  const unsigned = signatureField.value.replace(/((?:^|;)\s*b\s*=)[^;]*/, '$1')
  const header = signed.join('') + canonicalize({ ...signatureField, value: unsigned })
  const signature = Uint8Array.from(atob(tags.get('b') ?? ''), (character) => character.charCodeAt(0))
  if (signature.length !== 256) throw new Error('Only messages signed with a 2048-bit key are supported')
  return { header, signature: hexToBigInt(bytesToHex(signature)), signer: tags.get('d')?.toLowerCase() ?? '', tags }
}

function readClaim({ header, signature, signer }: SignedHeader): SignedMessage {
  const from = findEmail(header, 'from:')
  if (!from) throw new Error('This message does not have exactly one sender')
  const domain = from.email.split('@').at(-1)!
  if (!`.${domain}`.endsWith(`.${signer}`) && !`.${signer}`.endsWith(`.${domain}`)) {
    throw new Error("The signature on this message is not from the sender's mail provider")
  }
  const subject = findField(header, 'subject:')
  const text = header.slice(subject.index + 8, subject.index + 8 + subject.length)
  const code = text.startsWith(CLAIM_SUBJECT) ? text.slice(CLAIM_SUBJECT.length) : ''
  if (!/^[0-9a-f]{62}$/.test(code)) throw new Error('The subject of this message is not the one shown here')
  return {
    header,
    signature,
    from: from.email,
    fromField: from.field,
    emailIndex: from.emailIndex,
    subjectIndex: subject.index,
    claimCode: `0x00${code}`,
  }
}

/** Finds the one email in a field such as `from:`, in lowercase. Returns null if the field holds several, or none. */
export function findEmail(header: string, prefix: string) {
  const field = findField(header, prefix)
  const start = field.index + prefix.length
  const value = header.slice(start, start + field.length)
  // One email, with or without a name. The circuit refuses the same characters outside quotes.
  const [, bracketed] = /^(?:[^"<>,:;()@\\]|"(?:[^"\\]|\\.)*")*<([^<>]*)>$/.exec(value) ?? []
  const email = bracketed ?? value
  if (/[<>,:;()\s"]/.test(email) || header.split(/\r\n/).filter((line) => line.startsWith(prefix)).length !== 1) return null
  const emailIndex = start + value.length - email.length - (bracketed === undefined ? 0 : 1)
  return { email: email.toLowerCase(), emailIndex, field }
}

/** Relaxed canonicalization, RFC 6376 section 3.4.2. */
const canonicalize = ({ name, value }: Field) =>
  `${name}:${value.replace(/\r\n/g, '').replace(/[ \t]+/g, ' ').replace(/^ | $/g, '')}`

/** `length` counts the value only. */
export function findField(header: string, prefix: string): { index: number; length: number } {
  const index = header.startsWith(prefix) ? 0 : header.indexOf(`\r\n${prefix}`) + 2
  if (index === 1) throw new Error(`The signature of this message does not cover its ${prefix.slice(0, -1)} field`)
  return { index, length: header.indexOf('\r\n', index) - index - prefix.length }
}
