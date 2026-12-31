import {
  concat,
  encodeAbiParameters,
  keccak256,
  numberToHex,
  pad,
  sha256,
  slice,
  stringToHex,
  type Address,
  type Hex,
} from 'viem'

/** Says that a mail provider signs messages from a domain with this 2048-bit RSA key. */
export interface SigningKey {
  domain: string
  modulus: Hex
}

/** What the contract needs, besides a proof, to link an email profile to a hidden owner. */
export interface EmailClaim {
  emailId: Hex
  commitment: Hex
  claimNumber: bigint
  /** A recent block. Its hash makes the claim code impossible to know in advance. */
  anchorBlock: bigint
  /** The email behind a random value. The proof is about this, and the attestor connects it to the email ID. */
  blindedEmail: Hex
}

/** JSON form of a claim, with integers as decimal strings. */
export interface EmailClaimJson extends Omit<EmailClaim, 'claimNumber' | 'anchorBlock'> {
  claimNumber: string
  anchorBlock: string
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

/**
 * The text a wallet signs to derive its link secret. Changing it would lose every existing hidden link.
 */
export const emailLinkSecretMessage = (chainId: number, contract: Address) =>
  [
    'Opidex: unlock my hidden email links',
    '',
    'Sign this only in Opidex. Anyone who has this signature can see and release your email links.',
    '',
    `Contract: ${contract.toLowerCase()}`,
    `Chain: ${chainId}`,
  ].join('\n')

const hashWords = (...words: Hex[]): Hex =>
  keccak256(encodeAbiParameters(words.map(() => ({ type: 'bytes32' })), words))

/** Hides the owner of a link behind a salt. */
export const emailOwnerHash = (owner: Address, salt: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [owner, salt]))

export const emailReleaseLock = (releaseKey: Hex): Hex => hashWords(releaseKey)

/** What the contract stores for a claimed email. */
export const emailCommitment = (emailId: Hex, ownerHash: Hex, releaseLock: Hex): Hex =>
  hashWords(emailId, ownerHash, releaseLock)

/** Everything an owner needs for one claim. Publishing shows the salt and the lock. Only a release shows the key. */
export interface EmailLinkKeys {
  salt: Hex
  ownerHash: Hex
  releaseKey: Hex
  releaseLock: Hex
  commitment: Hex
}

/** Each claim gets its own keys, so using them on one reveals nothing that works on a later one. */
export function emailLinkKeys(secret: Hex, owner: Address, emailId: Hex, claimNumber: bigint): EmailLinkKeys {
  const derive = (purpose: 'salt' | 'release') =>
    hashWords(secret, emailId, numberToHex(claimNumber, { size: 32 }), stringToHex(purpose, { size: 32 }))
  const salt = derive('salt')
  const releaseKey = derive('release')
  const ownerHash = emailOwnerHash(owner, salt)
  const releaseLock = emailReleaseLock(releaseKey)
  return { salt, ownerHash, releaseKey, releaseLock, commitment: emailCommitment(emailId, ownerHash, releaseLock) }
}

/** A claim message has this subject, followed by the claim code. The proof checks the exact text. */
export const CLAIM_SUBJECT = 'Opidex claim '

/** Hides a normalized email behind 32 random bytes, so that a public proof can name it. Fits one proof field. */
export const blindEmail = (email: string, blinding: Hex): Hex =>
  pad(slice(sha256(concat([blinding, stringToHex(email)])), 1), { size: 32 })
