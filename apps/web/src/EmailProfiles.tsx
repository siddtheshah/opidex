import type { ClaimedProfile, EmailClaimDraft, EmailProfile, OpidexClient } from '@opidex/protocol'
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import type { Address, Hex } from 'viem'
import type { Wallet } from './App.tsx'
import { sendLocalMail, proveEmail } from './email-claim.ts'
import { complaints, describeError, formatDate } from './format.ts'
import { VolumeForm } from './VolumeForm.tsx'
import { ReviewForm, ReviewList, useReviews } from './Reviews.tsx'

interface Props {
  client: OpidexClient
  wallet: Wallet
  /** Updates the rest of the page. Never rejects. */
  onChanged(): Promise<void>
  busy: boolean
  setBusy(busy: boolean): void
}

interface Found {
  email: string
  emailId: Hex
  profile: EmailProfile | null
  /** The registered profile that holds this email. */
  holder: ClaimedProfile | null
}

/** Finds, creates and claims profiles that belong to an email account. */
export function EmailProfiles({ client, wallet, onChanged, busy, setBusy }: Props) {
  const [email, setEmail] = useState('')
  const [draft, setDraft] = useState<EmailClaimDraft | null>(null)
  const [found, setFound] = useState<Found | null>(null)
  const [mine, setMine] = useState<ClaimedProfile | null>(null)
  // Emails are not public, so only ones typed on this page can be shown beside their profile.
  const [names, setNames] = useState<ReadonlyMap<Hex, string>>(new Map())
  const lastShow = useRef(0)
  const [result, setResult] = useState<{ error: boolean; message: string } | null>(null)

  async function run(action: () => Promise<void>, success?: string, refresh?: () => Promise<void>) {
    setBusy(true)
    setResult(null)
    try {
      await action()
      if (success) setResult({ error: false, message: success })
      // A failed reload must not make a finished transaction look like it failed.
      await refresh?.().catch((cause: unknown) =>
        setResult({
          error: true,
          message: `${success} This page could not update, so reload to see it. (${describeError(cause)})`,
        }),
      )
    } catch (cause) {
      setResult({ error: true, message: describeError(cause) })
    } finally {
      setBusy(false)
    }
  }

  async function show(target: string) {
    // A refresh after a complaint runs while the page is unlocked, so a newer lookup can overtake it.
    const turn = ++lastShow.current
    try {
      const { emailId, profile } = await client.lookUpEmail(target)
      const owner = profile?.claim?.owner
      const holder = owner ? await client.getClaimedProfile(owner.address) : null
      if (turn !== lastShow.current) return
      setNames((known) => new Map(known).set(emailId, target))
      setFound({ email: target, emailId, profile, holder })
    } catch (cause) {
      if (turn === lastShow.current) throw cause
    }
  }

  const loadMine = useCallback(async () => setMine(await client.getClaimedProfile(wallet.address)), [client, wallet.address])

  useEffect(() => {
    if (wallet.handle) loadMine().catch((cause: unknown) => setResult({ error: true, message: describeError(cause) }))
  }, [loadMine, wallet.handle])

  async function reload() {
    await onChanged()
    await loadMine()
    if (found) await show(found.email)
  }

  const lookUp = (event: FormEvent) => {
    event.preventDefault()
    setFound(null)
    setDraft(null)
    void run(() => show(email.trim()))
  }

  const create = (target: string) =>
    run(
      async () => void (await client.createEmailProfile(target)),
      'Unclaimed profile created.',
      () => show(target),
    )

  const startClaim = (target: string) =>
    run(async () => setDraft(await client.prepareEmailClaim(wallet.address, target)))

  const claim = (started: EmailClaimDraft, message: string) =>
    run(
      async () => {
        await client.claimEmail(wallet.address, started, message, (sent, about) => proveEmail(client.deployment.signingKeys, sent, about))
        setDraft(null)
      },
      'Your profile holds this email account and its complaints for the next year.',
      reload,
    )

  const release = (id: Hex) =>
    run(() => client.releaseEmail(wallet.address, id), 'Email account released. Its complaints so far still count for your profile.', reload)

  const isMine = found?.holder?.address === wallet.address

  return (
    <section aria-label="Email profiles">
      <h2>Email profiles</h2>
      <p className="muted">
        Look up any email account to read or submit complaints. Whoever controls the mailbox can claim its profile.
      </p>
      <form className="row" onSubmit={lookUp}>
        <label>
          Email account
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="alex@example.com"
            required
            autoComplete="off"
          />
        </label>
        <button className="primary" disabled={busy}>
          Find profile
        </button>
      </form>
      {result && (
        <p className={result.error ? 'error' : 'success'} role={result.error ? 'alert' : 'status'}>
          {result.message}
        </p>
      )}

      {found && (
        <article className="card" aria-label="Profile found">
          <h3>{found.email}</h3>
          {found.profile ? (
            <p>
              {found.holder ? `Claimed by @${found.holder.handle}` : 'Unclaimed'} ·{' '}
              {complaints((found.holder ?? found.profile).reviewCount)}
            </p>
          ) : (
            <>
              <p>No profile yet. Submitting a complaint creates one, or you can create it now.</p>
              <p className="muted">
                A profile is permanent. It never shows the email, but anyone who knows the email can find it.
              </p>
              <button className="primary" disabled={busy} onClick={() => void create(found.email)}>
                Create unclaimed profile
              </button>
            </>
          )}
          {found.holder && found.holder.emails.length > 1 && (
            <p className="muted">
              This profile holds {found.holder.emails.length} email accounts. Their complaints count together.
            </p>
          )}
          {isMine && <p className="muted">Your profile holds this email account.</p>}
          {isMine && (
            <VolumeForm
              key={found.emailId}
              busy={busy}
              run={run}
              onQuote={(transactionIds) => client.quoteVolume(found.email, transactionIds)}
              onPay={(quote) => run(() => client.payForVolume(wallet.address, quote), 'These sales now count towards your complaint rate.', reload)}
            />
          )}
          {wallet.handle ? (
            draft ? (
              <ClaimForm
                key={draft.claimCode}
                draft={draft}
                handle={wallet.handle}
                busy={busy}
                run={run}
                onProve={(message) => claim(draft, message)}
                onRestart={() => startClaim(found.email)}
              />
            ) : (
              <button className="primary" disabled={busy} onClick={() => void startClaim(found.email)}>
                {isMine ? 'Renew for a year' : 'Is this yours? Claim it'}
              </button>
            )
          ) : (
            <p className="muted">Register a profile above to claim this email account.</p>
          )}
        </article>
      )}
      {found && (
        <EmailComplaints
          key={found.emailId}
          client={client}
          wallet={wallet}
          busy={busy}
          setBusy={setBusy}
          email={found.email}
          emailId={found.emailId}
          holder={found.holder?.address}
          onPublished={async () => {
            await Promise.all([
              onChanged(),
              show(found.email).catch((cause: unknown) =>
                setResult({ error: true, message: `This page could not update. Reload to see your complaint. (${describeError(cause)})` }),
              ),
            ])
          }}
        />
      )}

      {wallet.handle && (
        <>
          <h3>Your email accounts</h3>
          {mine?.emails.length === 0 && <p className="muted">You have not claimed any email accounts.</p>}
          {mine?.emails.map(({ id, reviewCount, expiresAt }) => (
            <article className="card" key={id} aria-label="Claimed email">
              <strong>{names.get(id) ?? `Email profile ${id.slice(2, 10)}`}</strong>
              <p className="muted">
                {complaints(reviewCount)} · find it above to renew by {formatDate(expiresAt)}
              </p>
              <button className="link" disabled={busy} onClick={() => void release(id)}>
                Release
              </button>
            </article>
          ))}
        </>
      )}
    </section>
  )
}

interface ClaimProps {
  draft: EmailClaimDraft
  handle: string
  busy: boolean
  run(action: () => Promise<void>): Promise<void>
  onProve(message: string): Promise<void>
  /** A claim can run out, or lose to another one. Then it needs a new message. */
  onRestart(): Promise<void>
}

/** Asks for a message from the email account. Its mail provider's signature on it is what proves control. */
function ClaimForm({ draft, handle, busy, run, onProve, onRestart }: ClaimProps) {
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState('')

  const send = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => setMessage(await sendLocalMail(draft, password)))
  }
  const open = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) void run(async () => setMessage(await file.text()))
  }
  const prove = (event: FormEvent) => {
    event.preventDefault()
    void onProve(message)
  }

  return (
    <section aria-label="Claim this email account">
      <h4>1. Send a message from {draft.email}</h4>
      <p>
        Send it to a mailbox at another provider, and use the copy that arrives there. Some providers, such as Gmail, do
        not sign messages that you send to yourself. The subject must be exactly this. It works only for this claim, and
        only for a short time:
      </p>
      <p>
        <code aria-label="Subject">{draft.subject}</code>
      </p>
      <form className="row" onSubmit={send}>
        <label>
          Localnet mailbox password
          <input
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="mock-alex"
            required
            autoComplete="off"
            autoCapitalize="none"
          />
        </label>
        <button className="primary" disabled={busy}>
          Send from localnet mailbox
        </button>
      </form>
      <h4>2. Prove that you sent it</h4>
      <form onSubmit={prove}>
        <label>
          Original of the message, with all its headers
          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            rows={6}
            required
            spellCheck={false}
          />
        </label>
        <label>
          Or choose the downloaded message
          <input type="file" accept=".eml,.txt,message/rfc822,text/plain" onChange={open} />
        </label>
        <p className="muted">
          Your browser turns it into a proof, which can take a minute. The message stays on this device.
        </p>
        <p>
          Claiming is public and stays in the chain's history. Anyone who looks up this email will find @{handle}, with the
          complaints about all of your email accounts. Complaints that this email has or gets while you hold it stay on your
          profile, even if you release it.
        </p>
        <div className="actions">
          <button className="primary" disabled={busy}>
            {busy ? 'Working…' : 'Prove and claim'}
          </button>
          <button type="button" className="link" disabled={busy} onClick={() => void onRestart()}>
            Start again with a new message
          </button>
        </div>
      </form>
    </section>
  )
}

interface ComplaintProps extends Omit<Props, 'onChanged'> {
  email: string
  emailId: Hex
  holder: Address | undefined
  onPublished(): Promise<void>
}

/** Shows every complaint about the profile that holds the email, or about the email alone while it is unclaimed. */
function EmailComplaints({ client, wallet, busy, setBusy, email, emailId, holder, onPublished }: ComplaintProps) {
  const { reviews, loadError, load } = useReviews(
    useCallback(() => (holder ? client.listProfileReviews(holder) : client.listReviews(emailId)), [client, holder, emailId]),
  )
  return (
    <>
      <ReviewForm
        wallet={wallet}
        busy={busy}
        setBusy={setBusy}
        placeholder="pi_mock_sam_001"
        submitReview={(review) => client.submitEmailReview({ ...review, address: wallet.address, email })}
        onPublished={() => Promise.all([load(), onPublished()])}
      />
      <ReviewList client={client} reviews={reviews} loadError={loadError} />
    </>
  )
}
