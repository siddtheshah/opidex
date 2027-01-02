import { parseSignedMessage, EmailProver } from '@opidex/email-proof'
import { loadProvingPoints } from '@opidex/email-proof/points'
import type { ProveEmail } from '@opidex/protocol'
import type { Address } from 'viem'
import { claimLocally } from './claim.ts'
import type { EmailProvider, Log, MailAccount } from './email-providers/provider.ts'
import { daysAgo, freePort, startLocalnet } from './stack.ts'

/** A localnet mailbox. Whoever complains has to hold the email that paid. */
const CUSTOMER = 'alex@example.com'

export interface EmailTestOptions {
  provider: EmailProvider
  account: MailAccount
  arweaveDirectory: string
  /** Keeps the original, to look into a failure. */
  saveMessage?: (message: string) => Promise<void>
  log: Log
}

/** Claims a profile on a new localnet with a message from a real mailbox. Never logs the email. */
export async function runEmailTest({ provider, account, arweaveDirectory, saveMessage, log }: EmailTestOptions): Promise<void> {
  const { email } = account
  const signingKeys = await provider.signingKeys(email.split('@')[1]!)
  log(`✓ Read ${signingKeys.length} signing key${signingKeys.length === 1 ? '' : 's'} of ${provider.name}`)
  const localnet = await startLocalnet({
    rpcPort: 0, arweavePort: await freePort(), attestorPort: 0, mailPort: 0, arweaveDirectory, signingKeys,
    transactions: [{
      id: 'pi_mock_email_test', payerEmail: CUSTOMER, payeeEmail: email,
      amount: 42000, currency: 'USD', paidAt: daysAgo(30), status: 'succeeded',
    }],
  })
  let prover: EmailProver | undefined
  try {
    const { client, deployment } = localnet
    const [, owner, stranger] = (await client.localAddresses()) as [Address, Address, Address]
    await Promise.all([client.registerProfile(owner, 'owner'), client.registerProfile(stranger, 'stranger')])
    prover = await EmailProver.start(deployment.signingKeys, await loadProvingPoints())
    const prove: ProveEmail = prover.prove.bind(prover)
    await claimLocally(localnet, stranger, CUSTOMER, prove)
    await client.submitEmailReview({
      address: stranger, email, payerEmail: CUSTOMER, transactionId: 'pi_mock_email_test', title: 'Never arrived', body: 'A test complaint about a mocked payment.',
    })
    const { emailId } = await client.lookUpEmail(email)
    log('✓ A stranger complained about a mocked payment, which created an unclaimed profile for the email')

    const [draft, other] = await Promise.all([client.prepareEmailClaim(owner, email), client.prepareEmailClaim(stranger, email)])
    log('  Sending the claim message and waiting for a signed copy')
    const message = await provider.sendSigned(account, draft.subject, log)
    await saveMessage?.(message)
    const signed = parseSignedMessage(message)
    log(`✓ Got the message with the provider's signature. Its signed part has ${signed.header.length} bytes, and the limit is 1024`)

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
