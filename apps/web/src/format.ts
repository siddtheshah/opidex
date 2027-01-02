import { BaseError, ContractFunctionRevertedError } from 'viem'

const CONTRACT_ERRORS: Record<string, string> = {
  InvalidHandle: 'Use 3–32 characters: lowercase letters, numbers and underscores.',
  HandleTaken: 'That handle is taken.',
  AlreadyRegistered: 'This address already has a registered profile.',
  PaymentAlreadyReviewed: 'This transaction already has a review.',
  WrongClaimNumber: 'This email account was claimed in the meantime. Start again with a new message.',
  ClaimCodeExpired: 'This claim took too long. Start again with a new message.',
  InvalidEmailProof: 'This does not prove that you control the email account.',
  WrongEmailOwner: 'Another profile holds this email account now.',
  EmailNotClaimed: 'Nobody holds this email account now. Claim it again first.',
  ReviewsClosed: 'Reviews of this payment are closed.',
  PayerEmailNotHeld: 'Your profile no longer holds the email that paid. Claim it again first.',
  SelfReview: 'You cannot review a payment between two emails of your own profile.',
}

export function describeError(error: unknown): string {
  if (error instanceof BaseError) {
    const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError)
    const name = revert instanceof ContractFunctionRevertedError ? revert.data?.errorName : undefined
    return (name && CONTRACT_ERRORS[name]) || error.shortMessage
  }
  return error instanceof Error ? error.message : String(error)
}

/** Formats minor units with the currency's own number of decimals, and without ".00", which would make a rounded amount look exact. */
export function formatAmount(amount: bigint, currency: string): string {
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency, trailingZeroDisplay: 'stripIfInteger' })
  const decimals = format.resolvedOptions().maximumFractionDigits ?? 2
  const digits = amount.toString().padStart(decimals + 1, '0')
  const split = digits.length - decimals
  const decimal = decimals === 0 ? digits : `${digits.slice(0, split)}.${digits.slice(split)}`
  return format.format(decimal as unknown as number)
}

export const formatDate = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })

export const complaints = (count: number) => `${count} complaint${count === 1 ? '' : 's'}`
