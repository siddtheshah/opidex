import { createHmac } from 'node:crypto'
import type { Hex } from 'viem'

/** Turns a normalized email into the ID of its profile. */
export type EmailHasher = (email: string) => Hex

/** The key is a 32-byte secret. Losing it orphans every email profile, and leaking it lets anyone test guesses. */
export function createEmailHasher(key: Uint8Array): EmailHasher {
  if (key.length !== 32) throw new Error('The email hash key must be 32 bytes')
  return (email) => `0x${createHmac('sha256', key).update(`opidex:email:${email}`).digest('hex')}`
}
