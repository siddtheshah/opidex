import { parseSignedMessage, EmailProver } from '@opidex/email-proof'
import { loadProvingPoints } from '@opidex/email-proof/points'
import type { ProveEmail, SigningKey } from '@opidex/protocol'
import type { Address } from 'viem'
import type { SendSigned } from './real-mail.ts'
import { freePort, startLocalnet } from './stack.ts'

export interface EmailTestOptions {
  email: string
  signingKeys: readonly SigningKey[]
  sendSigned: SendSigned
  arweaveDirectory: string
  /** Keeps the original, to look into a failure. */
  saveMessage?: (message: string) => Promise<void>
  log: (line: string) => void
}

/** Claims a profile on a new localnet with a message from a real mailbox. Never logs the email. */
export async function runEmailTest({ email, signingKeys, sendSigned, arweaveDirectory, saveMessage, log }: EmailTestOptions): Promise<void> {
  const localnet = await startLocalnet({
    rpcPort: 0, arweavePort: await freePort(), attestorPort: 0, mailPort: 0, arweaveDirectory, signingKeys,
    transactions: [{
      id: 'pi_mock_email_test', payerEmail: 'customer@example.com', payeeEmail: email,
      amount: 42000, currency: 'USD', paidAt: '2026-12-01T12:00:00Z', status: 'succeeded',
    }],
  })
  let prover: EmailProver | undefined
  try {
    const { client, deployment } = localnet
    const [, owner, stranger] = (await client.localAddresses()) as [Address, Address, Address]
    await Promise.all([client.registerProfile(owner, 'owner'), client.registerProfile(stranger, 'stranger')])
    await client.submitEmailReview({
      address: stranger, email, transactionId: 'pi_mock_email_test', title: 'Never arrived', body: 'A test complaint about a mocked payment.',
    })
    const { emailId } = await client.lookUpEmail(email)
    log('✓ A stranger complained about a mocked payment, which created an unclaimed profile for the email')

    const [draft, other] = await Promise.all([client.prepareEmailClaim(owner, email), client.prepareEmailClaim(stranger, email)])
    log('  Sending the claim message to the mailbox itself and to an address that cannot receive it')
    const message = await sendSigned(draft.subject)
    await saveMessage?.(message)
    const signed = parseSignedMessage(message)
    log(`✓ Got the message with the provider's signature. Its signed part has ${signed.header.length} bytes, and the limit is 1024`)

    prover = await EmailProver.start(deployment.signingKeys, await loadProvingPoints())
    const prove: ProveEmail = prover.prove.bind(prover)
    const started = Date.now()
    await client.claimEmail(owner, draft, message, prove)
    const profile = await client.getClaimedProfile(owner)
    if (profile?.emails.length !== 1 || profile.emails[0]!.id !== emailId) throw new Error('The owner does not hold the claimed email')
    if ((await client.listProfileReviews(owner)).length !== 1) throw new Error('The complaint did not move to the owner')
    log(`✓ The contract accepted the proof, and the owner now holds the email and its complaint (${Math.round((Date.now() - started) / 1000)} seconds)`)

    // Checked last, because these would also be refused if nothing worked.
    await expectRefusal('An altered message', prove(message.replace(/^date: /im, 'Date: x'), draft))
    await expectRefusal("The same message for someone else's claim", prove(message, other))
    log('✓ Refused an altered message, and the same message for another claim')
  } finally {
    await prover?.stop()
    await localnet.stop()
  }
}

async function expectRefusal(what: string, attempt: Promise<unknown>): Promise<void> {
  const accepted = await attempt.then(() => true, () => false)
  if (accepted) throw new Error(`${what} was accepted`)
}
