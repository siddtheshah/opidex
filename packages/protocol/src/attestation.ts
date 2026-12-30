import { encodeAbiParameters, hexToString, keccak256, stringToHex, type Address, type Hex } from 'viem'

export const ProofType = { MockTransaction: 1, StripeReceipt: 2, OnChainPayment: 3 } as const
export type ProofType = (typeof ProofType)[keyof typeof ProofType]

/** The record every payment source produces. Amounts are in the currency's minor units. */
export interface Payment {
  paymentKey: Hex
  entityId: Hex
  reviewer: Address
  amount: bigint
  currency: Hex
  paidAt: bigint
  proofType: ProofType
  expiresAt: bigint
}

/** JSON form of a payment, with integers as decimal strings. */
export interface PaymentJson extends Omit<Payment, 'amount' | 'paidAt' | 'expiresAt'> {
  amount: string
  paidAt: string
  expiresAt: string
}

export interface AttestedPayment {
  payment: PaymentJson
  signature: Hex
}

export interface AttestedEntity {
  entityId: Hex
  name: string
  signature: Hex
}

export const attestationTypes = {
  Payment: [
    { name: 'paymentKey', type: 'bytes32' },
    { name: 'entityId', type: 'bytes32' },
    { name: 'reviewer', type: 'address' },
    { name: 'amount', type: 'uint128' },
    { name: 'currency', type: 'bytes3' },
    { name: 'paidAt', type: 'uint64' },
    { name: 'proofType', type: 'uint8' },
    { name: 'expiresAt', type: 'uint64' },
  ],
  EntityProfile: [
    { name: 'entityId', type: 'bytes32' },
    { name: 'name', type: 'string' },
  ],
  EmailProfile: [{ name: 'emailId', type: 'bytes32' }],
  EmailClaim: [
    { name: 'emailId', type: 'bytes32' },
    { name: 'commitment', type: 'bytes32' },
    { name: 'claimNumber', type: 'uint64' },
    { name: 'proofType', type: 'uint8' },
    { name: 'expiresAt', type: 'uint64' },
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

export function paymentToJson(payment: Payment): PaymentJson {
  return {
    ...payment,
    amount: payment.amount.toString(),
    paidAt: payment.paidAt.toString(),
    expiresAt: payment.expiresAt.toString(),
  }
}

export function paymentFromJson(json: PaymentJson): Payment {
  return { ...json, amount: BigInt(json.amount), paidAt: BigInt(json.paidAt), expiresAt: BigInt(json.expiresAt) }
}
