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
const RATES: Options<number | undefined> = new Map([
  ['Any rate', undefined],
  ['1% or less', 0.01],
  ['5% or less', 0.05],
  ['30% or less', 0.3],
])
const ORDERS: Options<ProfileSearch['order']> = new Map([
  ['Lowest complaint rate', 'lowest rate'],
  ['Highest complaint rate', 'highest rate'],
  ['Most complaints', 'most'],
  ['Fewest complaints', 'fewest'],
])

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
  const [rate, setRate] = useState('Any rate')
  const [order, setOrder] = useState('Lowest complaint rate')
  const [chosen, setCurrency] = useState<string | null>(null)

  const currencies = useMemo<Options<AmountKind>>(
    () => new Map(amountKindsOf(profiles).map((amounts) => [amountLabel(amounts), amounts])),
    [profiles],
  )
  const currency = chosen ?? [...currencies.keys()][0] ?? ''
  const found = useMemo(
    () =>
      searchProfiles(profiles, {
        text, kind: KINDS.get(kind), ...RANGES.get(range), maxRate: RATES.get(rate), amounts: currencies.get(currency), order: ORDERS.get(order)!,
      }),
    [profiles, text, kind, range, rate, currencies, currency, order],
  )

  return (
    <section aria-label="Search profiles" hidden={hidden}>
      <h1>Search profiles</h1>
      <p className="muted">
        Every review is a complaint backed by a payment. One payment, one review. The complaint rate is
        the share of a seller's counted sales that got a complaint. Sales count once the seller has paid a fee on them.
        Complaints always count, so complaints without counted sales rank worst.
      </p>
      <label>
        Name or handle
        <input type="search" value={text} onChange={(event) => setText(event.target.value)} placeholder="Northwind Movers" autoComplete="off" />
      </label>
      <div className="row">
        <Choice label="Kind" options={KINDS} value={kind} onChange={setKind} />
        <Choice label="Complaints" options={RANGES} value={range} onChange={setRange} />
        <Choice label="Complaint rate" options={RATES} value={rate} onChange={setRate} />
        {currencies.size > 1 && <Choice label="Rate in" options={currencies} value={currency} onChange={setCurrency} />}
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
