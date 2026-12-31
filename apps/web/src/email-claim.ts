import type { EmailClaimDraft, SigningKey } from '@opidex/protocol'
import g1Url from '@opidex/email-proof/points/g1_compressed.dat?url'
import g2Url from '@opidex/email-proof/points/g2.dat?url'
import type { Hex } from 'viem'

/** Proves a sent message in this browser. The prover is large, so it loads on first use and is freed after each proof. */
export async function proveEmail(keys: readonly SigningKey[], message: string, draft: EmailClaimDraft): Promise<Hex> {
  const [{ EmailProver }, g1, g2] = await Promise.all([import('@opidex/email-proof'), download(g1Url), download(g2Url)])
  const prover = await EmailProver.start(keys, { g1, g2 })
  try {
    return await prover.prove(message, draft)
  } finally {
    await prover.stop()
  }
}

/** Sends the message from a localnet mailbox, and returns the original as another mailbox would receive it. */
export async function sendLocalMail({ email, subject }: EmailClaimDraft, password: string): Promise<string> {
  const response = await fetch('/mail/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: email, password, subject }),
  })
  const { message, error } = (await response.json().catch(() => ({}))) as { message?: string; error?: string }
  if (!response.ok || !message) throw new Error(error ?? 'The localnet mail server is not available')
  return message
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new Error('The files for making a proof could not be loaded')
  return new Uint8Array(await response.arrayBuffer())
}
