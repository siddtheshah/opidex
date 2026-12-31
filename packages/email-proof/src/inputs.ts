import { hexToBytes, numberToHex, type Hex } from 'viem'
import type { SignedMessage } from './message.ts'
import { toLimbs, reductionParameter, type KeyRegistry } from './registry.ts'

const MAX_HEADER = 1024
const MAX_FROM_VALUE = 512

/** What a proof is about. The contract knows all of it except the email and the blinding. */
export interface EmailStatement {
  /** Normalized. */
  email: string
  blinding: Hex
  blindedEmail: Hex
  claimCode: Hex
}

/** Lays out one message for the circuit. Mistakes that a person can fix are named here, before the slow part. */
export async function circuitInputs(message: SignedMessage, statement: EmailStatement, registry: KeyRegistry) {
  const { email, blinding, blindedEmail, claimCode } = statement
  if (message.from !== email) throw new Error('This message was sent from a different email account, or from a tagged one')
  if (message.claimCode !== claimCode) throw new Error('This message is for a different claim. Send one with the subject shown here')
  if (message.header.length > MAX_HEADER || message.fromField.length > MAX_FROM_VALUE) {
    throw new Error('The signed part of this message is too long. Send a new one with fewer recipients or a shorter sender name')
  }
  const keys = registry.find(email.slice(email.indexOf('@') + 1))
  if (!keys.length) throw new Error('Opidex does not know the signing key of this mail provider yet')
  const header = Uint8Array.from(message.header, (character) => character.charCodeAt(0))
  const matches = await Promise.all(keys.map(({ modulus }) => isSignedBy(modulus, header, message.signature)))
  const key = keys[matches.indexOf(true)]
  if (!key) throw new Error("The mail provider's signature does not match this message. Copy the complete original")

  return {
    header: { storage: [...header, ...Array<number>(MAX_HEADER - header.length).fill(0)], len: header.length },
    signature: toLimbs(message.signature).map(String),
    pubkey: { modulus: toLimbs(key.modulus).map(String), redc: toLimbs(reductionParameter(key.modulus)).map(String) },
    from_index: message.fromField.index,
    from_length: message.fromField.length,
    email_index: message.emailIndex,
    email_length: email.length,
    at_index: email.indexOf('@'),
    subject_index: message.subjectIndex,
    blinding: [...hexToBytes(blinding)],
    registry_index: key.index,
    registry_path: key.path.map(String),
    registry_root: String(registry.root),
    blinded_email: blindedEmail,
    claim_code: claimCode,
  }
}

async function isSignedBy(modulus: bigint, header: Uint8Array<ArrayBuffer>, signature: bigint): Promise<boolean> {
  const bytes = (value: bigint) => hexToBytes(numberToHex(value, { size: 256 })) as Uint8Array<ArrayBuffer>
  const n = btoa(String.fromCharCode(...bytes(modulus))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n, e: 'AQAB' }, algorithm, false, ['verify'])
  return crypto.subtle.verify(algorithm, key, bytes(signature), header)
}
