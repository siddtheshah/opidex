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
  const [text = ''] = raw.trimStart().replace(/\r?\n/g, '\r\n').split('\r\n\r\n', 1)
  // The signature covers bytes, and positions count them, so each character has to be one byte.
  const head = Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join('')
  // A line that starts with a space continues the field before it.
  const fields = head.split(/\r\n(?![ \t])/).map((line) => {
    const colon = line.indexOf(':')
    return { name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1) }
  })

  // Forwarding services add signatures of their own, so any of several can be the right one.
  const reasons: string[] = []
  for (const field of fields.filter(({ name }) => name === 'dkim-signature')) {
    try {
      return readSignature(fields, field)
    } catch (error) {
      reasons.push((error as Error).message)
    }
  }
  // The sender's own provider signs first, so its signature is the lowest one.
  throw new Error(reasons.at(-1) ?? 'This message has no signature from its mail provider. Send it to another mailbox and use the copy that arrives there')
}

interface Field {
  name: string
  value: string
}

function readSignature(fields: readonly Field[], signatureField: Field): SignedMessage {
  const tags = new Map(
    signatureField.value.split(';').map((tag) => {
      const [name = '', ...value] = tag.split('=')
      return [name.trim(), value.join('=').replace(/\s/g, '')] as const
    }),
  )
  const signer = tags.get('d')?.toLowerCase() ?? ''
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

  const from = findField(header, 'from:')
  const value = header.slice(from.index + 5, from.index + 5 + from.length)
  // One sender, with or without a name. The circuit refuses the same characters outside quotes.
  const [, bracketed] = /^(?:[^"<>,:;()@\\]|"(?:[^"\\]|\\.)*")*<([^<>]*)>$/.exec(value) ?? []
  const email = bracketed ?? value
  if (/[<>,:;()\s"]/.test(email) || header.split(/\r\n/).filter((line) => line.startsWith('from:')).length !== 1) {
    throw new Error('This message does not have exactly one sender')
  }
  const domain = email.toLowerCase().split('@').at(-1)!
  if (!`.${domain}`.endsWith(`.${signer}`) && !`.${signer}`.endsWith(`.${domain}`)) {
    throw new Error("The signature on this message is not from the sender's mail provider")
  }
  const subject = findField(header, 'subject:')
  const text = header.slice(subject.index + 8, subject.index + 8 + subject.length)
  const code = text.startsWith(CLAIM_SUBJECT) ? text.slice(CLAIM_SUBJECT.length) : ''
  if (!/^[0-9a-f]{62}$/.test(code)) throw new Error('The subject of this message is not the one shown here')
  return {
    header,
    signature: hexToBigInt(bytesToHex(signature)),
    from: email.toLowerCase(),
    fromField: from,
    emailIndex: from.index + 5 + value.length - email.length - (bracketed === undefined ? 0 : 1),
    subjectIndex: subject.index,
    claimCode: `0x00${code}`,
  }
}

/** Relaxed canonicalization, RFC 6376 section 3.4.2. */
const canonicalize = ({ name, value }: Field) =>
  `${name}:${value.replace(/\r\n/g, '').replace(/[ \t]+/g, ' ').replace(/^ | $/g, '')}`

/** `length` counts the value only. */
function findField(header: string, prefix: string): { index: number; length: number } {
  const index = header.startsWith(prefix) ? 0 : header.indexOf(`\r\n${prefix}`) + 2
  if (index === 1) throw new Error(`The signature of this message does not cover its ${prefix.slice(0, -1)} field`)
  return { index, length: header.indexOf('\r\n', index) - index - prefix.length }
}
