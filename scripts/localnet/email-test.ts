import { parseSignedMessage, EmailProver } from '@opidex/email-proof'
import { loadProvingPoints } from '@opidex/email-proof/points'
import type { ProveEmail, SigningKey } from '@opidex/protocol'
import type { Address } from 'viem'
import type { SendToSelf } from './real-mail.ts'
import { freePort, startLocalnet } from './stack.ts'

export interface EmailTestOptions {
  email: string
  signingKeys: readonly SigningKey[]
  sendToSelf: SendToSelf
  arweaveDirectory: string
  /** Keeps the original, to look into a failure. */
  saveMessage?: (message: string) => Promise<void>
  log: (line: string) => void
}

/** Claims a profile on a new localnet with a message from a real mailbox. Never logs the email. */
export async function runEmailTest({ email, signingKeys, sendToSelf, arweaveDirectory, saveMessage, log }: EmailTestOptions): Promise<void> {
  const localnet = await startLocalnet({
    rpcPort: 0, arweavePort: await freePort(), attestorPort: 0, mailPort: 0, arweaveDirectory, signingKeys,
  })
  let prover: EmailProver | undefined
  try {
    const { client, deployment } = localnet
    const [, owner, stranger] = (await client.localAddresses()) as [Address, Address, Address]
    await Promise.all([client.registerProfile(owner, 'owner'), client.registerProfile(stranger, 'stranger')])
    const unclaimed = await client.createEmailProfile(email)
    log('✓ A stranger created an unclaimed profile for the email')

    const [draft, other] = await Promise.all([client.prepareEmailClaim(owner, email), client.prepareEmailClaim(stranger, email)])
    log('  Sending the claim message and waiting for it to arrive')
    const message = await sendToSelf(draft.subject)
    await saveMessage?.(message)
    const signed = parseSignedMessage(message)
    log(`✓ The message arrived with a signature. Its signed part has ${signed.header.length} bytes, and the limit is 1024`)

    prover = await EmailProver.start(deployment.signingKeys, await loadProvingPoints())
    const prove: ProveEmail = prover.prove.bind(prover)
    await expectRefusal('An altered message', prove(message.replace(/^date: /im, 'Date: x'), draft))
    await expectRefusal("The same message for someone else's claim", prove(message, other))
    log('✓ Refused an altered message, and the same message for another claim')

    const started = Date.now()
    const claimed = await client.claimEmail(draft, message, prove)
    if (claimed.id !== unclaimed.id || !claimed.claim) throw new Error('The claim did not reach the unclaimed profile')
    const owned = await client.listClaimedEmails(owner)
    if (owned.length !== 1 || owned[0]!.id !== unclaimed.id) throw new Error('The owner does not hold the claimed email')
    log(`✓ The contract accepted the proof, and the owner now holds the profile (${Math.round((Date.now() - started) / 1000)} seconds)`)
  } finally {
    await prover?.stop()
    await localnet.stop()
  }
}

async function expectRefusal(what: string, attempt: Promise<unknown>): Promise<void> {
  const accepted = await attempt.then(() => true, () => false)
  if (accepted) throw new Error(`${what} was accepted`)
}
