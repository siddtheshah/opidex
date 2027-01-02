import { encodeAbiParameters, hexToString, keccak256, stringToHex, type Address, type Hex } from 'viem'

export const ProofType = { MockTransaction: 1, StripeReceipt: 2, OnChainPayment: 3 } as const
export type ProofType = (typeof ProofType)[keyof typeof ProofType]

/**
 * The right of whoever paid to review the payee once. It is public once used, so it holds no exact amount or date and no
 * payment ID.
 */
export interface ReviewTicket {
  /** The same for every report of one payment. Only the attestor can work it out. */
  id: Hex
  reportId: Hex
  /** The email that paid. Only a profile that holds it can use the ticket. */
  payerId: Hex
  payeeId: Hex
  /** Minor units, rounded with `roundAmount`. */
  amount: bigint
  currency: Hex
  proofType: ProofType
}

/** JSON form of a ticket, with the amount as a decimal string. */
export interface ReviewTicketJson extends Omit<ReviewTicket, 'amount'> {
  amount: string
}

export interface SignedTicket {
  ticket: ReviewTicketJson
  signature: Hex
}

export interface AttestedEntity {
  entityId: Hex
  name: string
  signature: Hex
}

/** What the attestor signs about the sales of an email, in one currency. The contract counts them once the fee is paid. */
export interface VolumeStatement {
  emailId: Hex
  currency: Hex
  proofType: ProofType
  /** Rounded payments in minor units, added up. Covers every sale that the seller wants to count so far. */
  amount: bigint
  /** The price of one minor unit, which turns the fee into the chain's own currency. */
  weiPerUnit: bigint
  expiresAt: bigint
}

/** JSON form of a statement, with decimal strings. */
export interface SignedVolumeJson extends Omit<VolumeStatement, 'amount' | 'weiPerUnit' | 'expiresAt'> {
  amount: string
  weiPerUnit: string
  expiresAt: string
  signature: Hex
}

export const attestationTypes = {
  EntityProfile: [
    { name: 'entityId', type: 'bytes32' },
    { name: 'name', type: 'string' },
  ],
  EmailProfile: [{ name: 'emailId', type: 'bytes32' }],
  EmailBinding: [
    { name: 'emailId', type: 'bytes32' },
    { name: 'blindedEmail', type: 'bytes32' },
  ],
  VolumeStatement: [
    { name: 'emailId', type: 'bytes32' },
    { name: 'currency', type: 'bytes3' },
    { name: 'proofType', type: 'uint8' },
    { name: 'amount', type: 'uint128' },
    { name: 'weiPerUnit', type: 'uint128' },
    { name: 'expiresAt', type: 'uint64' },
  ],
} as const

/** Signed for `recordDomain`, so a ticket is valid on every chain of its environment. */
export const ticketTypes = {
  ReviewTicket: [
    { name: 'id', type: 'bytes32' },
    { name: 'reportId', type: 'bytes32' },
    { name: 'payerId', type: 'bytes32' },
    { name: 'payeeId', type: 'bytes32' },
    { name: 'amount', type: 'uint128' },
    { name: 'currency', type: 'bytes3' },
    { name: 'proofType', type: 'uint8' },
  ],
} as const

export function attestationDomain(chainId: number, contract: Address) {
  return { name: 'Opidex', version: '1', chainId, verifyingContract: contract } as const
}

/** Entity IDs and payment keys are compared as text, so only the lowercase form is valid. */
export const isBytes32 = (value: unknown): value is Hex => typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value)

function sourceKey(kind: 'entity' | 'payment', source: string, id: string): Hex {
  if (!source || !id) throw new Error(`A ${kind} key needs a source and an ID`)
  return keccak256(
    encodeAbiParameters([{ type: 'string' }, { type: 'string' }, { type: 'string' }], [`opidex:${kind}`, source, id]),
  )
}

export const entityIdFor = (source: string, merchantId: string) => sourceKey('entity', source, merchantId)
export const paymentKeyFor = (source: string, paymentId: string) => sourceKey('payment', source, paymentId)

export function encodeCurrency(code: string): Hex {
  if (!/^[A-Z]{3}$/.test(code)) throw new Error(`Invalid currency code: ${code}`)
  return stringToHex(code)
}

export const decodeCurrency = (currency: Hex) => hexToString(currency)

/** Rounds to one significant digit, so a review does not show what was paid exactly. The contract accepts nothing finer. */
export function roundAmount(amount: bigint): bigint {
  const unit = 10n ** BigInt(amount.toString().length - 1)
  return ((amount + unit / 2n) / unit) * unit
}

export const ticketToJson = (ticket: ReviewTicket): ReviewTicketJson => ({ ...ticket, amount: ticket.amount.toString() })

export const ticketFromJson = (json: ReviewTicketJson): ReviewTicket => ({ ...json, amount: BigInt(json.amount) })
