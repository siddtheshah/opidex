import type { OpidexClient, ProfileTotals } from '@opidex/protocol'
import { useCallback } from 'react'
import type { Wallet } from './App.tsx'
import { summary } from './format.ts'
import { ReviewForm, ReviewList, useReviews } from './Reviews.tsx'

interface Props {
  client: OpidexClient
  profile: ProfileTotals
  wallet: Wallet
  onBack(): void
  onChanged(): Promise<void>
  busy: boolean
  setBusy(busy: boolean): void
}

export function EntityProfile({ client, profile, wallet, onBack, onChanged, busy, setBusy }: Props) {
  const { reviews, loadError, load } = useReviews(useCallback(() => client.listReviews(profile.id), [client, profile.id]))

  return (
    <section>
      <button className="link" disabled={busy} onClick={onBack}>
        ← All profiles
      </button>
      <h1>{profile.name}</h1>
      <p className="muted">
        Unofficial profile · {summary(profile)}
      </p>

      <ReviewForm
        wallet={wallet}
        busy={busy}
        setBusy={setBusy}
        placeholder="pi_mock_northwind_001"
        submitReview={(review) => client.submitReview({ ...review, address: wallet.address, entityId: profile.id })}
        onPublished={() => Promise.all([load(), onChanged()])}
      />

      <ReviewList client={client} reviews={reviews} loadError={loadError} />
    </section>
  )
}
