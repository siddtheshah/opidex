import { AttestorError, isBytes32 } from '@opidex/protocol'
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
