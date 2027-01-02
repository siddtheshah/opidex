import { OpidexClient, ProfileKind, type ProfileTotals } from '@opidex/protocol'
import { useCallback, useEffect, useState } from 'react'
import type { Address } from 'viem'
import { ProfilePanel } from './ProfilePanel.tsx'
import { EmailProfiles } from './EmailProfiles.tsx'
import { EntityProfile } from './EntityProfile.tsx'
import { describeError } from './format.ts'
import { ProfileList } from './ProfileList.tsx'
import { ReviewedProfile } from './ReviewedProfile.tsx'

/** A local wallet. Its handle is null until its address registers a profile. */
export interface Wallet {
  address: Address
  handle: string | null
}

export function App() {
  const [client, setClient] = useState<OpidexClient | null>(null)
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [walletIndex, setWalletIndex] = useState(0)
  const [profiles, setProfiles] = useState<ProfileTotals[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (connected: OpidexClient) => {
    // The first local address deploys the contract, so it is not offered as a reviewer.
    const addresses = (await connected.localAddresses()).slice(1, 5)
    const [loadedWallets, entities, indexed] = await Promise.all([
      Promise.all(addresses.map(async (address) => ({ address, handle: await connected.handleOf(address) }))),
      connected.listEntities(),
      connected.listProfiles(),
    ])
    setWallets(loadedWallets)
    // The index starts with a profile's first review or counted sale, so other businesses come from their own list.
    const listed = new Set(indexed.map(({ id }) => id))
    const others = entities.filter(({ id }) => !listed.has(id))
    setProfiles([
      ...indexed,
      ...others.map(({ id, name }) => ({ id, name, kind: ProfileKind.Business, reviewCount: 0, totals: [] })),
    ])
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

  const selected = profiles.find(({ id }) => id === selectedId)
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
        <ProfileList profiles={profiles} busy={busy} hidden={!!selected} onSelect={setSelectedId} />
        {selected && selected.kind !== ProfileKind.Business ? (
          <ReviewedProfile key={`profile:${selected.id}`} client={client} profile={selected} onBack={() => setSelectedId(null)} busy={busy} />
        ) : selected ? (
          <EntityProfile
            key={`${selected.id}:${wallet.address}`}
            client={client}
            profile={selected}
            wallet={wallet}
            onBack={() => setSelectedId(null)}
            onChanged={onChanged}
            busy={busy}
            setBusy={setBusy}
          />
        ) : (
          <EmailProfiles key={`emails:${wallet.address}`} client={client} wallet={wallet} onChanged={onChanged} busy={busy} setBusy={setBusy} />
        )}
      </main>
    </>
  )
}
