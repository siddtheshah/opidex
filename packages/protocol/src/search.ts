import { ProofType } from './attestation.ts'
import { ProfileKind, type ProfileTotals } from './client.ts'

/** Amounts add up only within one currency, and mocked payments stay apart from real ones. */
export interface AmountKind {
  currency: string
  mocked: boolean
}

export interface ProfileSearch {
  /** Part of a name or handle, in any case. An @ in front finds only handles. */
  text?: string
  kind?: ProfileKind
  minReviews?: number
  maxReviews?: number
  /** Keeps only profiles whose complaint rate is known and not higher, such as 0.05 for 5%. */
  maxRate?: number
  /** Rates are compared within one kind of amount. Without it, every rate is unknown. */
  amounts?: AmountKind
  order: 'lowest rate' | 'highest rate' | 'most' | 'fewest'
}

/** The rounded amounts of a profile's reviewed payments and of the sales it paid a fee to count, in minor units. */
export function amountsOf({ totals }: ProfileTotals, { currency, mocked }: AmountKind): { reviewed: bigint; volume: bigint } {
  const matching = totals.filter(
    (total) => total.currency === currency && (total.proofType === ProofType.MockTransaction) === mocked,
  )
  return {
    reviewed: matching.reduce((sum, { reviewed }) => sum + reviewed, 0n),
    volume: matching.reduce((sum, { volume }) => sum + volume, 0n),
  }
}

/**
 * The review score: the share of counted sales, by amount, that got a complaint. Lower is better.
 *
 * Complaints without any counted sales give Infinity, the worst rate, so a seller gains nothing by not paying the fee.
 * With neither there is nothing to judge, which gives null. A seller who counts only some sales can be above 1.
 */
export function complaintRate({ reviewed, volume }: { reviewed: bigint; volume: bigint }): number | null {
  if (volume === 0n) return reviewed === 0n ? null : Infinity
  return Number(reviewed) / Number(volume)
}

/** The kinds of amount that any of these profiles has, real payments first, then by currency. */
export function amountKindsOf(profiles: readonly ProfileTotals[]): AmountKind[] {
  const kinds = new Map<string, AmountKind>()
  for (const { currency, proofType, reviewed, volume } of profiles.flatMap(({ totals }) => totals)) {
    // A profile that lost an email with counted sales keeps an empty entry.
    if (reviewed === 0n && volume === 0n) continue
    const mocked = proofType === ProofType.MockTransaction
    kinds.set(`${mocked ? 1 : 0}${currency}`, { currency, mocked })
  }
  return [...kinds].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, kind]) => kind)
}

/** Filters and sorts profiles on the reader's device. */
export function searchProfiles(profiles: readonly ProfileTotals[], search: ProfileSearch): ProfileTotals[] {
  const { kind, minReviews = 0, maxReviews = Infinity, maxRate, amounts, order } = search
  const text = search.text?.trim().toLowerCase() ?? ''
  const label = ({ kind, name }: ProfileTotals) => (kind === ProfileKind.Registered ? `@${name}` : (name ?? '')).toLowerCase()
  const found = profiles
    .map((profile) => {
      const found = amounts ? amountsOf(profile, amounts) : { reviewed: 0n, volume: 0n }
      return { profile, ...found, rate: complaintRate(found) }
    })
    .filter(
      ({ profile, rate }) =>
        label(profile).includes(text) &&
        (kind === undefined || profile.kind === kind) &&
        profile.reviewCount >= minReviews &&
        profile.reviewCount <= maxReviews &&
        (maxRate === undefined || (rate !== null && rate <= maxRate)),
    )
  // Sorting is stable, so profiles that compare equal stay in the order of the contract.
  return found
    .sort((a, b) => {
      if (order === 'most') return b.profile.reviewCount - a.profile.reviewCount
      if (order === 'fewest') return a.profile.reviewCount - b.profile.reviewCount
      // Profiles with nothing to judge come last either way.
      if (a.rate === null || b.rate === null) return Number(a.rate === null) - Number(b.rate === null)
      // Among equal rates, the one with more money behind it comes first.
      if (a.rate === b.rate) return compare(b.volume, a.volume) || compare(b.reviewed, a.reviewed)
      return (a.rate < b.rate ? -1 : 1) * (order === 'lowest rate' ? 1 : -1)
    })
    .map(({ profile }) => profile)
}

const compare = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0)
