import { amountKindsOf, ProfileKind, searchProfiles, type AmountKind, type ProfileSearch, type ProfileTotals } from '@opidex/protocol'
import { useMemo, useState } from 'react'
import { amountLabel, profileLabel, summary } from './format.ts'

/** The choices of a list, by label. */
type Options<Value> = ReadonlyMap<string, Value>

const KINDS: Options<ProfileKind | undefined> = new Map([
  ['All kinds', undefined],
  ['Businesses', ProfileKind.Business],
  ['Registered profiles', ProfileKind.Registered],
  ['Unclaimed emails', ProfileKind.Email],
])
const RANGES: Options<Pick<ProfileSearch, 'minReviews' | 'maxReviews'>> = new Map([
  ['Any number', {}],
  ['None', { maxReviews: 0 }],
  ['1 or more', { minReviews: 1 }],
  ['5 or more', { minReviews: 5 }],
])
const SCORES: Options<number | undefined> = new Map([
  ['Any score', undefined],
  ['2% or less', 0.02],
  ['5% or less', 0.05],
  ['20% or less', 0.2],
])
const ORDERS: Options<ProfileSearch['order']> = new Map([
  ['Best score', 'best'],
  ['Worst score', 'worst'],
  ['Most complaints', 'most'],
  ['Fewest complaints', 'fewest'],
])

/** Nobody has a record yet, so every score is the same. */
const NO_AMOUNTS: AmountKind = { currency: '', mocked: false }
/** Long lists are cut, so that the page stays quick. Searching still covers every profile. */
const SHOWN = 50

interface Props {
  profiles: ProfileTotals[]
  busy: boolean
  /** It stays on the page while a profile is open, so that going back keeps the search. */
  hidden: boolean
  onSelect(id: string): void
}

export function ProfileList({ profiles, busy, hidden, onSelect }: Props) {
  const [text, setText] = useState('')
  const [kind, setKind] = useState('All kinds')
  const [range, setRange] = useState('Any number')
  const [score, setScore] = useState('Any score')
  const [order, setOrder] = useState('Best score')
  const [chosen, setCurrency] = useState<string | null>(null)

  const currencies = useMemo<Options<AmountKind>>(
    () => new Map(amountKindsOf(profiles).map((amounts) => [amountLabel(amounts), amounts])),
    [profiles],
  )
  const currency = chosen ?? [...currencies.keys()][0] ?? ''
  const found = useMemo(
    () =>
      searchProfiles(profiles, {
        text, kind: KINDS.get(kind), ...RANGES.get(range), maxScore: SCORES.get(score), amounts: currencies.get(currency) ?? NO_AMOUNTS, order: ORDERS.get(order)!,
      }),
    [profiles, text, kind, range, score, currencies, currency, order],
  )

  return (
    <section aria-label="Search profiles" hidden={hidden}>
      <h1>Search profiles</h1>
      <p className="muted">
        Every review is a complaint backed by a payment. One payment, one review. The score combines a seller's complaint
        rate with the sales behind it, and lower is better. Each complaint counts by the amount paid, so one about $1,000
        weighs as much as ten about $100. Sales count once the seller has paid a fee on them, and with the same
        complaints, more sales always lower the score.
      </p>
      <label>
        Name or handle
        <input type="search" value={text} onChange={(event) => setText(event.target.value)} placeholder="Northwind Movers" autoComplete="off" />
      </label>
      <div className="row">
        <Choice label="Kind" options={KINDS} value={kind} onChange={setKind} />
        <Choice label="Complaints" options={RANGES} value={range} onChange={setRange} />
        <Choice label="Score" options={SCORES} value={score} onChange={setScore} />
        {currencies.size > 1 && <Choice label="Score in" options={currencies} value={currency} onChange={setCurrency} />}
        <Choice label="Sort by" options={ORDERS} value={order} onChange={setOrder} />
      </div>
      <p className="muted" aria-live="polite">
        {found.length} {found.length === 1 ? 'profile' : 'profiles'}
        {found.length > SHOWN && `, showing the first ${SHOWN}`}
      </p>
      <ul className="entities">
        {found.slice(0, SHOWN).map((profile) => (
          <li key={profile.id}>
            <button disabled={busy} onClick={() => onSelect(profile.id)}>
              <strong>{profileLabel(profile)}</strong>
              <span className="muted">{summary(profile)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

interface ChoiceProps {
  label: string
  options: Options<unknown>
  value: string
  onChange(label: string): void
}

function Choice({ label, options, value, onChange }: ChoiceProps) {
  return (
    <label>
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {[...options.keys()].map((name) => (
          <option key={name}>{name}</option>
        ))}
      </select>
    </label>
  )
}
