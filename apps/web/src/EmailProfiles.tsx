import type { EmailClaimDraft, EmailProfile, OpidexClient } from '@opidex/protocol'
import { useRef, useState, type FormEvent } from 'react'
import type { Hex } from 'viem'
import type { Wallet } from './App.tsx'
import { sendLocalMail, proveEmail } from './email-claim.ts'
import { complaints, describeError, formatDate } from './format.ts'
import { ReviewForm, ReviewList, useReviews } from './Reviews.tsx'

interface Props {
  client: OpidexClient
  wallet: Wallet
  busy: boolean
  setBusy(busy: boolean): void
}

interface Found {
  email: string
  emailId: Hex
  profile: EmailProfile | null
  /** Every email profile that the same public owner shows, this one included. */
  ownerProfiles: EmailProfile[]
}

/** Finds, creates and claims profiles that belong to an email account. */
export function EmailProfiles({ client, wallet, busy, setBusy }: Props) {
  const [email, setEmail] = useState('')
  const [draft, setDraft] = useState<EmailClaimDraft | null>(null)
  const [found, setFound] = useState<Found | null>(null)
  const [mine, setMine] = useState<EmailProfile[] | null>(null)
  // Emails are not public, so only ones typed on this page can be shown beside their profile.
  const [names, setNames] = useState<ReadonlyMap<Hex, string>>(new Map())
  const lastShow = useRef(0)
  const [confirming, setConfirming] = useState<Hex | null>(null)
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
      const owner = profile?.claim?.publicOwner
      const ownerProfiles = owner ? await client.listPublicEmails(owner.address) : []
      if (turn !== lastShow.current) return
      setNames((known) => new Map(known).set(emailId, target))
      setFound({ email: target, emailId, profile, ownerProfiles })
    } catch (cause) {
      if (turn === lastShow.current) throw cause
    }
  }

  async function reload() {
    setMine(await client.listClaimedEmails(wallet.address))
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
        await client.claimEmail(started, message, (sent, about) => proveEmail(client.deployment.signingKeys, sent, about))
        setDraft(null)
      },
      'Your profile holds this email account for the next year. Your handle is not shown on it.',
      reload,
    )

  const release = (id: Hex) =>
    run(() => client.releaseEmail(wallet.address, id), 'Email account released. Its profile is unclaimed again.', reload)

  const publish = (id: Hex) =>
    run(
      async () => {
        await client.publishEmailLink(wallet.address, id)
        setConfirming(null)
      },
      'Your handle is now shown on this profile.',
      reload,
    )

  const foundClaim = found?.profile?.claim
  // A public owner is known at once. A hidden one is known only after the wallet has looked for its claims.
  // Commitments are compared, because someone else may have claimed the same profile since then.
  const isMine =
    !!foundClaim &&
    (foundClaim.publicOwner?.address === wallet.address ||
      mine?.some(({ claim }) => claim?.commitment === foundClaim.commitment))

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
              {describeClaim(found.profile)} · {complaints(found.profile.reviewCount)}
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
          {found.ownerProfiles.length > 1 && (
            <p className="muted">
              This owner shows {found.ownerProfiles.length} email profiles, with{' '}
              {complaints(found.ownerProfiles.reduce((sum, { reviewCount }) => sum + reviewCount, 0))} in total.
            </p>
          )}
          {isMine && (
            <p className="muted">
              Your profile holds this email account.
              {foundClaim?.publicOwner && ' Renewing hides your handle until you make it public again.'}
            </p>
          )}
          {wallet.handle ? (
            draft ? (
              <ClaimForm
                key={draft.claimCode}
                draft={draft}
                busy={busy}
                run={run}
                onProve={(message) => claim(draft, message)}
                onRestart={() => startClaim(found.email)}
              />
            ) : (
              <button className="primary" disabled={busy} onClick={() => void startClaim(found.email)}>
                {isMine ? 'Renew for a year' : foundClaim ? 'Is this yours? Claim or renew' : 'Is this yours? Claim it'}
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
          onPublished={() => show(found.email).catch((cause: unknown) =>
            setResult({ error: true, message: `This page could not update. Reload to see your complaint. (${describeError(cause)})` }),
          )}
        />
      )}

      {wallet.handle && (
        <>
          <h3>Your email accounts</h3>
          {!mine && (
            <button className="link" disabled={busy} onClick={() => void run(reload)}>
              Show the ones I claimed
            </button>
          )}
          {mine?.length === 0 && <p className="muted">You have not claimed any email accounts.</p>}
          {mine?.map((profile) => (
            <article className="card" key={profile.id} aria-label="Claimed email">
              <strong>{names.get(profile.id) ?? `Email profile ${profile.id.slice(2, 10)}`}</strong>
              <p className="muted">
                {profile.claim?.publicOwner ? 'Shown under your handle' : 'Handle not shown'} ·{' '}
                {complaints(profile.reviewCount)} · find it above to renew by {formatDate(profile.claim!.expiresAt)}
              </p>
              {confirming === profile.id ? (
                <>
                  <p>
                    Everyone will see that @{wallet.handle} holds this email profile. The record of it can never be
                    removed.
                  </p>
                  <div className="actions">
                    <button className="primary" disabled={busy} onClick={() => void publish(profile.id)}>
                      Show my handle permanently
                    </button>
                    <button className="link" disabled={busy} onClick={() => setConfirming(null)}>
                      Keep it hidden
                    </button>
                  </div>
                </>
              ) : (
                <div className="actions">
                  {!profile.claim?.publicOwner && (
                    <button className="link" disabled={busy} onClick={() => setConfirming(profile.id)}>
                      Make public
                    </button>
                  )}
                  <button className="link" disabled={busy} onClick={() => void release(profile.id)}>
                    Release
                  </button>
                </div>
              )}
            </article>
          ))}
        </>
      )}
    </section>
  )
}

interface ClaimProps {
  draft: EmailClaimDraft
  busy: boolean
  run(action: () => Promise<void>): Promise<void>
  onProve(message: string): Promise<void>
  /** A claim can run out, or lose to another one. Then it needs a new message. */
  onRestart(): Promise<void>
}

/** Asks for a message from the email account. Its mail provider's signature on it is what proves control. */
function ClaimForm({ draft, busy, run, onProve, onRestart }: ClaimProps) {
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState('')

  const send = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => setMessage(await sendLocalMail(draft, password)))
  }
  const prove = (event: FormEvent) => {
    event.preventDefault()
    void onProve(message)
  }

  return (
    <section aria-label="Claim this email account">
      <h4>1. Send a message from {draft.email}</h4>
      <p>It can go to any mailbox. The subject must be exactly this. It works only for this claim, and only for a short time:</p>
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
        <p className="muted">
          Your browser turns it into a proof, which can take a minute. The message stays on this device. The proof shows
          that this email account made this claim, but not who claimed it.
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

interface ComplaintProps extends Props {
  email: string
  emailId: Hex
  onPublished(): Promise<void>
}

/** Complaints belong to the profile, so they are here before anyone claims it and stay after someone does. */
function EmailComplaints({ client, wallet, busy, setBusy, email, emailId, onPublished }: ComplaintProps) {
  const { reviews, loadError, load } = useReviews(client, emailId)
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

function describeClaim({ claim }: EmailProfile): string {
  if (!claim) return 'Unclaimed'
  return claim.publicOwner ? `Claimed by @${claim.publicOwner.handle}` : 'Claimed, owner hidden'
}
