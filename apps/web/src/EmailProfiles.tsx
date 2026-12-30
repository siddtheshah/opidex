import { EmailProofType, type EmailProfile, type OpidexClient } from '@opidex/protocol'
import { useState, type FormEvent } from 'react'
import type { Hex } from 'viem'
import type { Account } from './App.tsx'
import { complaints, describeError, formatDate } from './format.ts'

const PROOF_LABELS: Record<EmailProofType, string> = {
  [EmailProofType.MockMailbox]: 'mocked mailbox',
  [EmailProofType.SignedMessage]: 'signed email',
}

interface Props {
  client: OpidexClient
  account: Account
  busy: boolean
  setBusy(busy: boolean): void
}

interface Found {
  email: string
  profile: EmailProfile | null
  /** Every email profile that the same public owner shows, this one included. */
  ownerProfiles: EmailProfile[]
}

/** Finds, creates and claims profiles that belong to an email address. */
export function EmailProfiles({ client, account, busy, setBusy }: Props) {
  const [email, setEmail] = useState('')
  const [evidence, setEvidence] = useState('')
  const [found, setFound] = useState<Found | null>(null)
  const [mine, setMine] = useState<EmailProfile[] | null>(null)
  // Addresses are not public, so only ones typed on this page can be shown beside their profile.
  const [names, setNames] = useState<ReadonlyMap<Hex, string>>(new Map())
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

  async function show(address: string) {
    const { emailId, profile } = await client.lookUpEmail(address)
    const owner = profile?.claim?.publicOwner
    const ownerProfiles = owner ? await client.listPublicEmails(owner.address) : []
    setNames((known) => new Map(known).set(emailId, address))
    setFound({ email: address, profile, ownerProfiles })
  }

  async function reload() {
    setMine(await client.listClaimedEmails(account.address))
    if (found) await show(found.email)
  }

  const lookUp = (event: FormEvent) => {
    event.preventDefault()
    setFound(null)
    setEvidence('')
    void run(() => show(email.trim()))
  }

  const create = (address: string) =>
    run(
      async () => void (await client.createEmailProfile(address)),
      'Unclaimed profile created.',
      () => show(address),
    )

  const claim = (event: FormEvent, address: string) => {
    event.preventDefault()
    void run(
      async () => {
        await client.claimEmail(account.address, address, evidence)
        setEvidence('')
      },
      'This email belongs to your account for the next year. Your handle is not shown on it.',
      reload,
    )
  }

  const release = (id: Hex) =>
    run(() => client.releaseEmail(account.address, id), 'Email released. Its profile is unclaimed again.', reload)

  const publish = (id: Hex) =>
    run(
      async () => {
        await client.publishEmailLink(account.address, id)
        setConfirming(null)
      },
      'Your handle is now shown on this profile.',
      reload,
    )

  const isMine = found?.profile && mine?.some(({ id }) => id === found.profile?.id)

  return (
    <section aria-label="Email profiles">
      <h2>Email profiles</h2>
      <p className="muted">
        Look up any email address. Anyone can create its profile, and whoever controls the mailbox can claim it.
      </p>
      <form className="row" onSubmit={lookUp}>
        <label>
          Email address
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
              <p>No profile yet.</p>
              <p className="muted">
                A profile is permanent. It never shows the email address, but anyone who knows the address can find it.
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
              You hold this email.
              {found.profile?.claim?.publicOwner && ' Renewing hides your handle until you make it public again.'}
            </p>
          )}
          {account.handle ? (
            <form className="claim row" onSubmit={(event) => claim(event, found.email)}>
              <label>
                {isMine ? 'To renew for a year, enter' : 'Is this yours? Enter'} the mocked mailbox code
                <input
                  value={evidence}
                  onChange={(event) => setEvidence(event.target.value)}
                  placeholder="mock-alex"
                  required
                  autoComplete="off"
                  autoCapitalize="none"
                />
              </label>
              <button className="primary" disabled={busy}>
                {isMine ? 'Renew claim' : 'Claim email'}
              </button>
            </form>
          ) : (
            <p className="muted">Register an account above to claim this email.</p>
          )}
        </article>
      )}

      {account.handle && (
        <>
          <h3>Your emails</h3>
          {!mine && (
            <button className="link" disabled={busy} onClick={() => void run(reload)}>
              Show the emails I claimed
            </button>
          )}
          {mine?.length === 0 && <p className="muted">You have not claimed any emails.</p>}
          {mine?.map((profile) => (
            <article className="card" key={profile.id} aria-label="Claimed email">
              <strong>{names.get(profile.id) ?? `Email profile ${profile.id.slice(2, 10)}`}</strong>
              <p className="muted">
                {profile.claim?.publicOwner ? 'Shown under your handle' : 'Handle not shown'} · {PROOF_LABELS[profile.claim!.proofType]} ·{' '}
                {complaints(profile.reviewCount)} · find it above to renew by {formatDate(profile.claim!.expiresAt)}
              </p>
              {confirming === profile.id ? (
                <>
                  <p>
                    Everyone will see that @{account.handle} holds this email profile. The record of it can never be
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

function describeClaim({ claim }: EmailProfile): string {
  if (!claim) return 'Unclaimed'
  const owner = claim.publicOwner ? `Claimed by @${claim.publicOwner.handle}` : 'Claimed, owner hidden'
  return `${owner} (${PROOF_LABELS[claim.proofType]})`
}
