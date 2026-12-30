import { ProofType, REVIEW_LIMITS, type EntitySummary, type OpidexClient, type PublishedReview } from '@opidex/protocol'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Account } from './App.tsx'
import { complaints, describeError, formatAmount, formatDate } from './format.ts'

const PROOF_LABELS: Record<ProofType, string> = {
  [ProofType.MockTransaction]: 'Mocked payment',
  [ProofType.StripeReceipt]: 'Stripe receipt',
  [ProofType.OnChainPayment]: 'On-chain payment',
}

interface Props {
  client: OpidexClient
  entity: EntitySummary
  account: Account
  onBack(): void
  onChanged(): Promise<void>
  busy: boolean
  setBusy(busy: boolean): void
}

export function EntityProfile({ client, entity, account, onBack, onChanged, busy, setBusy }: Props) {
  const [reviews, setReviews] = useState<PublishedReview[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setReviews((await client.listReviews(entity.id)).reverse())
      setLoadError(null)
    } catch (cause) {
      setLoadError(describeError(cause))
    }
  }, [client, entity.id])

  useEffect(() => {
    void load()
  }, [load])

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
        client={client}
        entity={entity}
        account={account}
        busy={busy}
        setBusy={setBusy}
        onPublished={() => Promise.all([load(), onChanged()])}
      />

      <h2>Complaints</h2>
      {loadError && (
        <p className="error" role="alert">
          {loadError}
        </p>
      )}
      {!reviews && !loadError && <p className="muted">Loading…</p>}
      {reviews?.length === 0 && <p className="muted">No complaints yet.</p>}
      {reviews?.map((review) => (
        <article className="card" key={review.paymentKey}>
          {review.document ? (
            <>
              <h3>{review.document.title}</h3>
              <p className="body">{review.document.body}</p>
            </>
          ) : (
            <p className="error">Review text unavailable: {review.documentError}</p>
          )}
          <p className="muted">
            @{review.handle} · paid {formatAmount(review.amount, review.currency)} on {formatDate(review.paidAt)} ·{' '}
            {PROOF_LABELS[review.proofType]} ·{' '}
            <a href={`${client.deployment.arweaveUrl}/${review.arweaveTxId}`} target="_blank" rel="noreferrer">
              Arweave copy
            </a>
          </p>
        </article>
      ))}
    </section>
  )
}

interface FormProps extends Pick<Props, 'client' | 'entity' | 'account' | 'busy' | 'setBusy'> {
  onPublished(): Promise<unknown>
}

function ReviewForm({ client, entity, account, busy, setBusy, onPublished }: FormProps) {
  const [transactionId, setTransactionId] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [result, setResult] = useState<{ error: boolean; message: string } | null>(null)

  if (!account.handle) return <p className="card">Register an account above to submit a complaint.</p>

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setResult(null)
    try {
      await client.submitReview({ account: account.address, entityId: entity.id, transactionId, title, body })
      setTransactionId('')
      setTitle('')
      setBody('')
      setResult({ error: false, message: 'Your complaint is published.' })
    } catch (cause) {
      setResult({ error: true, message: describeError(cause) })
      return
    } finally {
      setBusy(false)
    }
    // Reloading can wait on a slow gateway, so it runs after the page is unlocked.
    await onPublished()
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>Submit a complaint</h2>
      <label>
        Transaction ID
        <input
          value={transactionId}
          onChange={(event) => setTransactionId(event.target.value)}
          placeholder="pi_mock_northwind_001"
          required
          autoComplete="off"
          autoCapitalize="none"
        />
      </label>
      <label>
        Title
        <input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={REVIEW_LIMITS.title} />
      </label>
      <label>
        What went wrong?
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          required
          rows={5}
          maxLength={REVIEW_LIMITS.body}
        />
      </label>
      <p className="muted">
        This is public and permanent. It can never be edited or deleted, by you or by Opidex. Leave out private details.
      </p>
      <button className="primary" disabled={busy}>
        {busy ? 'Publishing…' : 'Publish permanently'}
      </button>
      {result && (
        <p className={result.error ? 'error' : 'success'} role={result.error ? 'alert' : 'status'}>
          {result.message}
        </p>
      )}
    </form>
  )
}
