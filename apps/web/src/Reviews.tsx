import { ProofType, REVIEW_LIMITS, type OpidexClient, type PublishedReview, type ReviewInput } from '@opidex/protocol'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { Wallet } from './App.tsx'
import { describeError, formatAmount, formatDate } from './format.ts'

const PROOF_LABELS: Record<ProofType, string> = {
  [ProofType.MockTransaction]: 'Mocked payment',
  [ProofType.StripeReceipt]: 'Stripe receipt',
  [ProofType.OnChainPayment]: 'On-chain payment',
}

/** Loads the reviews of a profile, newest first. `read` must keep its identity between renders. */
export function useReviews(read: () => Promise<PublishedReview[]>) {
  const [reviews, setReviews] = useState<PublishedReview[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const lastLoad = useRef(0)

  const load = useCallback(async () => {
    // A slow load must not replace a newer one.
    const turn = ++lastLoad.current
    try {
      const loaded = (await read()).reverse()
      if (turn !== lastLoad.current) return
      setReviews(loaded)
      setLoadError(null)
    } catch (cause) {
      if (turn === lastLoad.current) setLoadError(describeError(cause))
    }
  }, [read])

  useEffect(() => {
    void load()
  }, [load])

  return { reviews, loadError, load }
}

interface ListProps {
  client: OpidexClient
  reviews: PublishedReview[] | null
  loadError: string | null
}

export function ReviewList({ client, reviews, loadError }: ListProps) {
  return (
    <>
      <h2>Complaints</h2>
      {loadError && (
        <p className="error" role="alert">
          {loadError}
        </p>
      )}
      {!reviews && !loadError && <p className="muted">Loading…</p>}
      {reviews?.length === 0 && <p className="muted">No complaints yet.</p>}
      {reviews?.map((review) => (
        <article className="card" key={review.ticketId}>
          {review.document ? (
            <>
              <h3>{review.document.title}</h3>
              <p className="body">{review.document.body}</p>
            </>
          ) : (
            <p className="error">Review text unavailable: {review.documentError}</p>
          )}
          <p className="muted">
            @{review.handle} · paid about {formatAmount(review.amount, review.currency)} in the week of{' '}
            {formatDate(review.paidWeek)} ·{' '}
            {PROOF_LABELS[review.proofType]} ·{' '}
            <a href={`${client.deployment.arweaveUrl}/${review.arweaveTxId}`} target="_blank" rel="noreferrer">
              Arweave copy
            </a>
          </p>
        </article>
      ))}
    </>
  )
}

interface FormProps {
  wallet: Wallet
  busy: boolean
  setBusy(busy: boolean): void
  placeholder: string
  submitReview(review: Omit<ReviewInput, 'address'>): Promise<unknown>
  onPublished(): Promise<unknown>
}

export function ReviewForm({ wallet, busy, setBusy, placeholder, submitReview, onPublished }: FormProps) {
  const [transactionId, setTransactionId] = useState('')
  const [payerEmail, setPayerEmail] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  // `busy` also covers transactions elsewhere on the page.
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<{ error: boolean; message: string } | null>(null)

  if (!wallet.handle) return <p className="card">Register a profile above to submit a complaint.</p>

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setSubmitting(true)
    setResult(null)
    try {
      await submitReview({ transactionId, payerEmail, title, body })
      setTransactionId('')
      setPayerEmail('')
      setTitle('')
      setBody('')
      setResult({ error: false, message: 'Your complaint is published.' })
    } catch (cause) {
      setResult({ error: true, message: describeError(cause) })
      return
    } finally {
      setBusy(false)
      setSubmitting(false)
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
          placeholder={placeholder}
          required
          autoComplete="off"
          autoCapitalize="none"
        />
      </label>
      <label>
        Email you paid with
        <input
          type="email"
          value={payerEmail}
          onChange={(event) => setPayerEmail(event.target.value)}
          placeholder="alex@example.com"
          required
          autoComplete="off"
        />
      </label>
      <p className="muted">
        Your profile has to hold this email account. Claim it under Email profiles on the start page. Readers see only the
        week of the payment and a rounded amount.
      </p>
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
        {submitting ? 'Publishing…' : 'Publish permanently'}
      </button>
      {result && (
        <p className={result.error ? 'error' : 'success'} role={result.error ? 'alert' : 'status'}>
          {result.message}
        </p>
      )}
    </form>
  )
}
