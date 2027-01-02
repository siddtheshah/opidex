import { ProfileKind, type OpidexClient, type ProfileTotals } from '@opidex/protocol'
import { useCallback } from 'react'
import { profileLabel, summary } from './format.ts'
import { ReviewList, useReviews } from './Reviews.tsx'

interface Props {
  client: OpidexClient
  profile: ProfileTotals
  onBack(): void
  busy: boolean
}

/** Shows the complaints about a registered profile or an unclaimed email. A new one needs the email, so it starts from a lookup. */
export function ReviewedProfile({ client, profile: { id, kind }, profile, onBack, busy }: Props) {
  const registered = kind === ProfileKind.Registered
  const { reviews, loadError } = useReviews(
    useCallback(() => (registered ? client.listProfileReviews(id) : client.listReviews(id)), [client, registered, id]),
  )
  return (
    <section>
      <button className="link" disabled={busy} onClick={onBack}>
        ← All profiles
      </button>
      <h1>{profileLabel(profile)}</h1>
      <p className="muted">
        {registered ? 'Registered profile' : 'Unclaimed'} · {summary(profile)}
      </p>
      <ReviewList client={client} reviews={reviews} loadError={loadError} />
    </section>
  )
}
