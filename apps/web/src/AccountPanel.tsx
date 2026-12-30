import type { OpidexClient } from '@opidex/protocol'
import { useState, type FormEvent } from 'react'
import type { Account } from './App.tsx'
import { describeError } from './format.ts'

interface Props {
  client: OpidexClient
  accounts: Account[]
  selected: number
  onSelect(index: number): void
  onChanged(): Promise<void>
  /** Shared with the review form, so the wallet cannot change during a transaction. */
  busy: boolean
  setBusy(busy: boolean): void
}

export function AccountPanel({ client, accounts, selected, onSelect, onChanged, busy, setBusy }: Props) {
  const [handle, setHandle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const account = accounts[selected]!

  async function register(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await client.registerAccount(account.address, handle)
      await onChanged()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card" aria-label="Your account">
      <label>
        Localnet wallet
        <select value={selected} onChange={(event) => onSelect(Number(event.target.value))} disabled={busy}>
          {accounts.map(({ address, handle: name }, index) => (
            <option key={address} value={index}>
              {name ? `@${name}` : 'Not registered'} · {address.slice(0, 6)}…{address.slice(-4)}
            </option>
          ))}
        </select>
      </label>
      {account.handle ? (
        <p>
          Signed in as <strong>@{account.handle}</strong>
        </p>
      ) : (
        <form className="row" onSubmit={register}>
          <label>
            Choose a handle
            <input
              value={handle}
              onChange={(event) => setHandle(event.target.value)}
              required
              minLength={3}
              maxLength={32}
              autoComplete="off"
              autoCapitalize="none"
            />
          </label>
          <button className="primary" disabled={busy}>
            Register account
          </button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
