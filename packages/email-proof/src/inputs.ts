import { hexToBytes, numberToHex, type Hex } from 'viem'
import type { SignedMessage } from './message.ts'
import { toLimbs, reductionParameter, type KeyRegistry } from './registry.ts'

/** These limits are the same in circuits/shared. */
export const MAX_HEADER = 1024
export const MAX_FIELD_VALUE = 512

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
  if (message.header.length > MAX_HEADER || message.fromField.length > MAX_FIELD_VALUE) {
    throw new Error('The signed part of this message is too long. Send a new one with fewer recipients or a shorter sender name')
  }
  const key = await findKey(registry, email.slice(email.indexOf('@') + 1), message)

  return {
    ...signatureInputs(message, key),
    from_index: message.fromField.index,
    from_length: message.fromField.length,
    email_index: message.emailIndex,
    email_length: email.length,
    at_index: email.indexOf('@'),
    subject_index: message.subjectIndex,
    blinding: [...hexToBytes(blinding)],
    registry_root: String(registry.root),
    blinded_email: blindedEmail,
    claim_code: claimCode,
  }
}

interface Signed {
  header: string
  signature: bigint
}

type RegisteredKey = ReturnType<KeyRegistry['find']>[number]

/** Finds the registered key of a domain that made this signature. */
export async function findKey(registry: KeyRegistry, domain: string, { header, signature }: Signed): Promise<RegisteredKey> {
  const keys = registry.find(domain)
  if (!keys.length) throw new Error('Opidex does not know the signing key of this mail provider yet')
  const matches = await Promise.all(keys.map(({ modulus }) => isSignedBy(modulus, toBytes(header), signature)))
  const key = keys[matches.indexOf(true)]
  if (!key) throw new Error("The mail provider's signature does not match this message. Copy the complete original")
  return key
}

/** The inputs that every circuit needs to check a signature with a registered key. */
export const signatureInputs = ({ header, signature }: Signed, key: RegisteredKey) => ({
  header: { storage: [...toBytes(header.padEnd(MAX_HEADER, '\0'))], len: header.length },
  signature: toLimbs(signature).map(String),
  pubkey: { modulus: toLimbs(key.modulus).map(String), redc: toLimbs(reductionParameter(key.modulus)).map(String) },
  registry_index: key.index,
  registry_path: key.path.map(String),
})

/** The parser keeps one byte in each character. */
export const toBytes = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0))

async function isSignedBy(modulus: bigint, header: Uint8Array<ArrayBuffer>, signature: bigint): Promise<boolean> {
  const bytes = (value: bigint) => hexToBytes(numberToHex(value, { size: 256 })) as Uint8Array<ArrayBuffer>
  const n = btoa(String.fromCharCode(...bytes(modulus))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n, e: 'AQAB' }, algorithm, false, ['verify'])
  return crypto.subtle.verify(algorithm, key, bytes(signature), header)
}
