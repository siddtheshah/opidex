import { ProofType, type VolumeQuote } from '@opidex/protocol'
import { useState, type FormEvent } from 'react'
import { formatEther } from 'viem'
import { formatAmount } from './format.ts'

interface Props {
  busy: boolean
  run(action: () => Promise<void>): Promise<void>
  onQuote(transactionIds: string[]): Promise<VolumeQuote[]>
  onPay(quote: VolumeQuote): Promise<void>
}

/** Lets a seller count the sales of an email account, which puts complaints about them in proportion. */
export function VolumeForm({ busy, run, onQuote, onPay }: Props) {
  const [ids, setIds] = useState('')
  const [quotes, setQuotes] = useState<VolumeQuote[] | null>(null)

  const ask = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => setQuotes(await onQuote(ids.split(/[\s,]+/).filter(Boolean))))
  }

  return (
    <form onSubmit={ask} aria-label="Count your sales">
      <h4>Count your sales</h4>
      <p className="muted">
        Your score compares complaints with the sales you have paid a fee to count, and improves with more of them. The fee is burned, so nobody
        earns it. The total becomes public and permanent, but not your customers or transaction IDs.
      </p>
      <label>
        Transaction IDs of all your sales so far
        <textarea value={ids} onChange={(event) => { setIds(event.target.value); setQuotes(null) }} rows={3} required spellCheck={false} />
      </label>
      {!quotes && (
        <button className="primary" disabled={busy}>
          Work out the fee
        </button>
      )}
      {quotes?.length === 0 && <p>These sales are already counted.</p>}
      {quotes?.map((quote) => (
        <p key={quote.currency} className="actions">
          <span>
            About {formatAmount(quote.amount, quote.currency)} in sales
            {quote.proofType === ProofType.MockTransaction && ' (mocked)'}, for a fee of {formatEther(quote.fee)} ETH
          </span>
          <button type="button" className="primary" disabled={busy} onClick={() => void onPay(quote).then(() => setQuotes(null))}>
            Pay and count
          </button>
        </p>
      ))}
    </form>
  )
}
