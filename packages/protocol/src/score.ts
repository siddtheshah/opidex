/** The rounded amounts of a profile's reviewed payments and of the sales it paid a fee to count, in minor units. */
export interface Amounts {
  currency: string
  reviewed: bigint
  volume: bigint
}

/** How much money counts as one observation, in minor units of each currency. Higher is stricter on small sellers. */
export type ScoreUnits = Readonly<Record<string, bigint>>

export const SCORE_UNITS: ScoreUnits = { USD: 10_000n, EUR: 10_000n }

/** The share of counted sales, by amount, that got a complaint. Null without counted sales, and above 1 if only some count. */
export const complaintRate = ({ reviewed, volume }: Amounts): number | null =>
  volume === 0n ? null : Number(reviewed) / Number(volume)

/**
 * Combines the complaint rate with the sales behind it, from 0 to 1. Lower is better.
 *
 * It is the root-mean-square distance from a perfect record. The true complaint rate p is unknown. Starting from every
 * rate being equally likely, the record makes it follow a beta distribution with b = 1 + complaints and a = 1 + sales
 * without one. The score is sqrt(E[p²]), which is sqrt(mean² + variance).
 *
 * Complaints can exceed the volume, because sellers choose which sales to count. A surplus of x sales multiplies the
 * starting value a = 1 by 1 + x, so a shortfall of x divides it by 1 + x.
 *
 * With the same complaints, more volume always gives a lower score. Each step below only falls, or only rises, as volume
 * grows, so rounding can at most make two scores equal. `searchProfiles` then compares the volumes themselves.
 */
export function complaintScore({ currency, reviewed, volume }: Amounts, units: ScoreUnits = SCORE_UNITS): number {
  // Without any amounts the unit does not matter.
  const unit = reviewed === 0n && volume === 0n ? 1n : Object.hasOwn(units, currency) && units[currency]
  if (!unit) throw new Error(`The score has no unit for sales in ${currency}`)
  const b = 1 + Number(reviewed) / Number(unit)
  const surplus = Number(volume - reviewed) / Number(unit)
  const a = surplus >= 0 ? 1 + surplus : 1 / (1 - surplus)
  // E[p²] = b (b + 1) / ((a + b) (a + b + 1))
  return Math.sqrt(1 / (1 + a / b) / (1 + a / (b + 1)))
}
