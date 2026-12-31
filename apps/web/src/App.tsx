import { OpidexClient, type EntitySummary } from '@opidex/protocol'
import { useCallback, useEffect, useState } from 'react'
import type { Address } from 'viem'
import { ProfilePanel } from './ProfilePanel.tsx'
import { EmailProfiles } from './EmailProfiles.tsx'
import { EntityProfile } from './EntityProfile.tsx'
import { complaints, describeError } from './format.ts'

/** A local wallet. Its handle is null until its address registers a profile. */
export interface Wallet {
  address: Address
  handle: string | null
}

export function App() {
  const [client, setClient] = useState<OpidexClient | null>(null)
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [walletIndex, setWalletIndex] = useState(0)
  const [entities, setEntities] = useState<EntitySummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (connected: OpidexClient) => {
    // The first local address deploys the contract, so it is not offered as a reviewer.
    const addresses = (await connected.localAddresses()).slice(1, 5)
    const [loadedWallets, loadedEntities] = await Promise.all([
      Promise.all(addresses.map(async (address) => ({ address, handle: await connected.handleOf(address) }))),
      connected.listEntities(),
    ])
    setWallets(loadedWallets)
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
  const wallet = wallets[walletIndex]
  if (!client || !wallet) return <main className="notice">Connecting to localnet…</main>

  const selected = entities.find((entity) => entity.id === selectedId)
  // Never rejects: a failed reload must not make a finished transaction look like it failed.
  const onChanged = () =>
    refresh(client).then(
      () => setRefreshError(null),
      (cause: unknown) => setRefreshError(describeError(cause)),
    )

  return (
    <>
      <header>
        <button className="brand" disabled={busy} onClick={() => setSelectedId(null)}>
          Opidex
        </button>
        <span className="tag">Localnet · mocked payments</span>
      </header>
      <main>
        {refreshError && (
          <p className="error" role="alert">
            Your change went through, but this page could not update. Reload to see it. ({refreshError})
          </p>
        )}
        <ProfilePanel
          key={wallet.address}
          client={client}
          wallets={wallets}
          selected={walletIndex}
          onSelect={setWalletIndex}
          onChanged={onChanged}
          busy={busy}
          setBusy={setBusy}
        />
        {selected ? (
          <EntityProfile
            key={`${selected.id}:${wallet.address}`}
            client={client}
            entity={selected}
            wallet={wallet}
            onBack={() => setSelectedId(null)}
            onChanged={onChanged}
            busy={busy}
            setBusy={setBusy}
          />
        ) : (
          <>
            <section>
              <h1>Businesses</h1>
              <p className="muted">Every review is a complaint backed by a real payment. One payment, one review.</p>
              <ul className="entities">
                {entities.map((entity) => (
                  <li key={entity.id}>
                    <button disabled={busy} onClick={() => setSelectedId(entity.id)}>
                      <strong>{entity.name}</strong>
                      <span className="muted">{complaints(entity.reviewCount)} · volume undisclosed</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            <EmailProfiles key={wallet.address} client={client} wallet={wallet} busy={busy} setBusy={setBusy} />
          </>
        )}
      </main>
    </>
  )
}
