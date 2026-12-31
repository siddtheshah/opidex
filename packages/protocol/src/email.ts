import { encodeAbiParameters, keccak256, type Address, type Hex } from 'viem'

/** How the attestor checked that a claimant controls an email account. */
export const EmailProofType = { MockMailbox: 1, SignedMessage: 2 } as const
export type EmailProofType = (typeof EmailProofType)[keyof typeof EmailProofType]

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

/** Each claim gets its own salt, so releasing one reveals nothing that works on a later claim. */
export const emailLinkSalt = (secret: Hex, emailId: Hex, claimNumber: bigint): Hex =>
  keccak256(
    encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint64' }], [secret, emailId, claimNumber]),
  )

/** Proves ownership of a link without showing the owner's address. */
export const emailOwnerHash = (owner: Address, salt: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [owner, salt]))

/** What the contract stores for a claimed email. */
export const emailCommitment = (emailId: Hex, ownerHash: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [emailId, ownerHash]))
