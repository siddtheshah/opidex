import type { EmailClaimDraft, ProveEmail } from '@opidex/protocol'
import type { Address } from 'viem'
import type { Localnet } from './stack.ts'

type Mailboxes = Pick<Localnet, 'mail' | 'mailboxes'>

/** Sends the message for a claim from its localnet mailbox. */
export async function sendClaim({ mail, mailboxes }: Mailboxes, { email, subject }: EmailClaimDraft): Promise<string> {
  const mailbox = mailboxes.find((known) => known.email === email)
  const message = mailbox && (await mail.send({ from: email, password: mailbox.password, subject }))
  if (!message) throw new Error('There is no localnet mailbox for this claim')
  return message
}

/** Adds the email of a localnet mailbox to a registered profile. */
export async function claimLocally(localnet: Localnet, address: Address, email: string, prove: ProveEmail): Promise<void> {
  const draft = await localnet.client.prepareEmailClaim(address, email)
  await localnet.client.claimEmail(address, draft, await sendClaim(localnet, draft), prove)
}
