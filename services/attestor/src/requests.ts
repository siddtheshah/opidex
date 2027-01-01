import { AttestorError, isBytes32, normalizeEmail } from '@opidex/protocol'
import type { Hex } from 'viem'

export const ATTESTATION_LIFETIME_SECONDS = 15 * 60

export function requireObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null) throw new AttestorError('INVALID_REQUEST', 'Expected a JSON object')
  return input as Record<string, unknown>
}

export function requireBytes32(value: unknown, field: string): Hex {
  if (!isBytes32(value)) {
    throw new AttestorError('INVALID_REQUEST', `${field} must be a lowercase 32-byte hex value`)
  }
  return value
}

/** Returns the normalized email. */
export function requireEmail(value: unknown): string {
  if (typeof value !== 'string') throw new AttestorError('INVALID_REQUEST', 'email is required')
  try {
    return normalizeEmail(value)
  } catch (error) {
    throw new AttestorError('INVALID_REQUEST', (error as Error).message)
  }
}
