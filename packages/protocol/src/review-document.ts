import { bytesToHex, hexToBytes, sha256, type Hex } from 'viem'

export const REVIEW_LIMITS = { title: 120, body: 5000 } as const

/** The public, permanent JSON stored on Arweave. It never contains the raw transaction ID. */
export interface ReviewDocument {
  schema: 'opidex-review/1'
  entityId: Hex
  paymentKey: Hex
  title: string
  body: string
}

const BYTES32 = /^0x[0-9a-f]{64}$/

export function parseReviewDocument(value: unknown): ReviewDocument {
  if (typeof value !== 'object' || value === null) throw new Error('Review document must be an object')
  const { schema, entityId, paymentKey, title, body } = value as Record<string, unknown>
  if (schema !== 'opidex-review/1') throw new Error('Unsupported review document schema')
  if (typeof entityId !== 'string' || !BYTES32.test(entityId)) throw new Error('Invalid review entity')
  if (typeof paymentKey !== 'string' || !BYTES32.test(paymentKey)) throw new Error('Invalid review payment key')
  return {
    schema,
    entityId: entityId as Hex,
    paymentKey: paymentKey as Hex,
    title: requireText('title', title),
    body: requireText('body', body),
  }
}

function requireText(field: 'title' | 'body', value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`Review ${field} is required`)
  if (value.length > REVIEW_LIMITS[field]) {
    throw new Error(`Review ${field} is longer than ${REVIEW_LIMITS[field]} characters`)
  }
  return value
}

/** Serializes in a fixed key order, so the same review always has the same bytes and hash. */
export function encodeReviewDocument(document: ReviewDocument): Uint8Array {
  const { schema, entityId, paymentKey, title, body } = parseReviewDocument(document)
  return new TextEncoder().encode(JSON.stringify({ schema, entityId, paymentKey, title, body }))
}

export const hashContent = (bytes: Uint8Array): Hex => sha256(bytes)

/** Arweave transaction IDs are 32 bytes in base64url, so they fit in a bytes32. */
export function arweaveIdToHex(id: string): Hex {
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw new Error(`Invalid Arweave transaction ID: ${id}`)
  const binary = atob(id.replaceAll('-', '+').replaceAll('_', '/') + '=')
  return bytesToHex(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
}

export function arweaveIdFromHex(hex: Hex): string {
  const bytes = hexToBytes(hex)
  if (bytes.length !== 32) throw new Error(`Invalid Arweave transaction ID: ${hex}`)
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace('=', '')
}
