import {
  concat,
  pad,
  sha256,
  slice,
  stringToHex,
  type Hex,
} from 'viem'

/** Says that a mail provider signs messages from a domain with this 2048-bit RSA key. */
export interface SigningKey {
  domain: string
  modulus: Hex
}

/** What the contract needs, besides a proof, to add an email to the profile of the address that sends it. */
export interface EmailClaim {
  emailId: Hex
  claimNumber: bigint
  /** A recent block. Its hash makes the claim code impossible to know in advance. */
  anchorBlock: bigint
  /** The email behind a random value. The proof is about this, and the attestor connects it to the email ID. */
  blindedEmail: Hex
}

/** The attestor's statement that a blinded email and an email ID belong to the same email account. */
export interface EmailBinding {
  emailId: Hex
  /** Normalized. */
  email: string
  blinding: Hex
  blindedEmail: Hex
  signature: Hex
}

/**
 * Returns the one form of an email that gets a profile: lowercase, without a "+tag".
 * Errors never repeat the email, because they can reach logs.
 */
export function normalizeEmail(input: string): string {
  const [local = '', domain = '', ...rest] = input.trim().toLowerCase().split('@')
  const base = local.split('+', 1)[0]!
  const valid =
    rest.length === 0 &&
    input.length <= 320 &&
    /^[a-z0-9!#$%&'*/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*/=?^_`{|}~-]+)*$/.test(base) &&
    base.length <= 64 &&
    /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(domain) &&
    domain.length <= 253
  if (!valid) throw new Error('Enter a valid email account, such as name@example.com')
  return `${base}@${domain}`
}

/** A claim message has this subject, followed by the claim code. The proof checks the exact text. */
export const CLAIM_SUBJECT = 'Opidex claim '

/** Hides a normalized email behind 32 random bytes, so that a public proof can name it. Fits one proof field. */
export const blindEmail = (email: string, blinding: Hex): Hex =>
  pad(slice(sha256(concat([blinding, stringToHex(email)])), 1), { size: 32 })
