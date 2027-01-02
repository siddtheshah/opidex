import type { EntitySummary, OpidexClient } from '@opidex/protocol'
import { useCallback } from 'react'
import type { Wallet } from './App.tsx'
import { complaints } from './format.ts'
import { ReviewForm, ReviewList, useReviews } from './Reviews.tsx'

interface Props {
  client: OpidexClient
  entity: EntitySummary
  wallet: Wallet
  onBack(): void
  onChanged(): Promise<void>
  busy: boolean
  setBusy(busy: boolean): void
}

export function EntityProfile({ client, entity, wallet, onBack, onChanged, busy, setBusy }: Props) {
  const { reviews, loadError, load } = useReviews(useCallback(() => client.listReviews(entity.id), [client, entity.id]))

  return (
    <section>
      <button className="link" disabled={busy} onClick={onBack}>
        ← All businesses
      </button>
      <h1>{entity.name}</h1>
      <p className="muted">
        Unofficial profile · {complaints(entity.reviewCount)} · volume undisclosed
      </p>

      <ReviewForm
        wallet={wallet}
        busy={busy}
        setBusy={setBusy}
        placeholder="pi_mock_northwind_001"
        submitReview={(review) => client.submitReview({ ...review, address: wallet.address, entityId: entity.id })}
        onPublished={() => Promise.all([load(), onChanged()])}
      />

      <ReviewList client={client} reviews={reviews} loadError={loadError} />
    </section>
  )
}
