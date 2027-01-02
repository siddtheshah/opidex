import { ProofType } from './attestation.ts'
import { ProfileKind, type ProfileTotals } from './client.ts'
import { complaintScore, type Amounts } from './score.ts'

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
  /** Such as 0.05 for 5%. */
  maxScore?: number
  /** Scores are compared within one kind of amount. */
  amounts: AmountKind
  order: 'best' | 'worst' | 'most' | 'fewest'
}

/** The rounded amounts of a profile's reviewed payments and of the sales it paid a fee to count, in minor units. */
export function amountsOf({ totals }: ProfileTotals, { currency, mocked }: AmountKind): Amounts {
  const matching = totals.filter(
    (total) => total.currency === currency && (total.proofType === ProofType.MockTransaction) === mocked,
  )
  return {
    currency,
    reviewed: matching.reduce((sum, { reviewed }) => sum + reviewed, 0n),
    volume: matching.reduce((sum, { volume }) => sum + volume, 0n),
  }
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
  const { kind, minReviews = 0, maxReviews = Infinity, maxScore = Infinity, amounts, order } = search
  const text = search.text?.trim().toLowerCase() ?? ''
  const label = ({ kind, name }: ProfileTotals) => (kind === ProfileKind.Registered ? `@${name}` : (name ?? '')).toLowerCase()
  // Sorting is stable, so profiles that compare equal stay in the order of the contract.
  return profiles
    .map((profile) => {
      const found = amountsOf(profile, amounts)
      return { profile, ...found, score: complaintScore(found) }
    })
    .filter(
      ({ profile, score }) =>
        label(profile).includes(text) &&
        (kind === undefined || profile.kind === kind) &&
        profile.reviewCount >= minReviews &&
        profile.reviewCount <= maxReviews &&
        score <= maxScore,
    )
    .sort((a, b) => {
      if (order === 'most') return b.profile.reviewCount - a.profile.reviewCount
      if (order === 'fewest') return a.profile.reviewCount - b.profile.reviewCount
      // Rounding can make very similar scores equal. Then fewer complaints are better, and then more sales.
      const better = a.score - b.score || compare(a.reviewed, b.reviewed) || compare(b.volume, a.volume)
      return order === 'best' ? better : -better
    })
    .map(({ profile }) => profile)
}

const compare = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0)
