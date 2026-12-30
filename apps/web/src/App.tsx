import { OpidexClient, type EntitySummary } from '@opidex/protocol'
import { useCallback, useEffect, useState } from 'react'
import type { Address } from 'viem'
import { AccountPanel } from './AccountPanel.tsx'
import { EntityProfile } from './EntityProfile.tsx'
import { complaints, describeError } from './format.ts'

export interface Account {
  address: Address
  handle: string | null
}

export function App() {
  const [client, setClient] = useState<OpidexClient | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [accountIndex, setAccountIndex] = useState(0)
  const [entities, setEntities] = useState<EntitySummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (connected: OpidexClient) => {
    // The first local account deploys the contract, so it is not offered as a reviewer.
    const addresses = (await connected.localAccounts()).slice(1, 5)
    const [loadedAccounts, loadedEntities] = await Promise.all([
      Promise.all(addresses.map(async (address) => ({ address, handle: await connected.handleOf(address) }))),
      connected.listEntities(),
    ])
    setAccounts(loadedAccounts)
    setEntities(loadedEntities)
  }, [])

  useEffect(() => {
    OpidexClient.connect('/api')
      .then(async (connected) => {
        await refresh(connected)
        setClient(connected)
      })
      .catch((cause: unknown) => setError(describeError(cause)))
  }, [refresh])

  if (error) {
    return (
      <main className="notice" role="alert">
        <h1>Localnet is not reachable</h1>
        <p>
          Run <code>npm run localnet:setup</code>, then reload this page.
        </p>
        <p className="muted">{error}</p>
      </main>
    )
  }
  const account = accounts[accountIndex]
  if (!client || !account) return <main className="notice">Connecting to localnet…</main>

  const selected = entities.find((entity) => entity.id === selectedId)
  const onChanged = () => refresh(client)

  return (
    <>
      <header>
        <button className="brand" onClick={() => setSelectedId(null)}>
          Opidex
        </button>
        <span className="tag">Localnet · mocked payments</span>
      </header>
      <main>
        <AccountPanel
          key={account.address}
          client={client}
          accounts={accounts}
          selected={accountIndex}
          onSelect={setAccountIndex}
          onChanged={onChanged}
        />
        {selected ? (
          <EntityProfile
            key={`${selected.id}:${account.address}`}
            client={client}
            entity={selected}
            account={account}
            onBack={() => setSelectedId(null)}
            onChanged={onChanged}
          />
        ) : (
          <section>
            <h1>Businesses</h1>
            <p className="muted">Every review is a complaint backed by a real payment. One payment, one review.</p>
            <ul className="entities">
              {entities.map((entity) => (
                <li key={entity.id}>
                  <button onClick={() => setSelectedId(entity.id)}>
                    <strong>{entity.name}</strong>
                    <span className="muted">{complaints(entity.reviewCount)} · volume undisclosed</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </>
  )
}
