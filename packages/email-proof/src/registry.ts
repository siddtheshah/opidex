import type { SigningKey } from '@opidex/protocol'
import { numberToHex, type Hex } from 'viem'

interface RegisteredKey {
  domain: string
  modulus: bigint
}

export type FieldHash = (fields: bigint[]) => Promise<bigint>

const KEY_BITS = 2048
const REGISTRY_DEPTH = 8
const DOMAIN_FIELDS = 9

/** The 120-bit pieces that the circuit works with, lowest first. */
export const toLimbs = (value: bigint) =>
  Array.from({ length: 18 }, (_, index) => (value >> BigInt(index * 120)) & ((1n << 120n) - 1n))

/** The Barrett parameter that noir-bignum 0.9 expects. */
export const reductionParameter = (modulus: bigint) => (1n << BigInt(2 * KEY_BITS + 6)) / modulus

function packDomain(domain: string): bigint[] {
  const bytes = new TextEncoder().encode(domain)
  return Array.from({ length: DOMAIN_FIELDS }, (_, field) => {
    let packed = 0n
    for (let index = 0; index < 31; index++) packed = packed * 256n + BigInt(bytes[field * 31 + index] ?? 0)
    return packed
  })
}

/** A Merkle tree over the signing keys. The contract stores only the root, so a proof does not show the provider. */
export class KeyRegistry {
  readonly root: bigint
  readonly #keys: readonly RegisteredKey[]
  readonly #levels: readonly bigint[][]

  private constructor(keys: readonly RegisteredKey[], levels: bigint[][]) {
    this.#keys = keys
    this.#levels = levels
    this.root = levels.at(-1)![0]!
  }

  static async build(signingKeys: readonly SigningKey[], hash: FieldHash): Promise<KeyRegistry> {
    const keys = signingKeys.map(({ domain, modulus }) => ({ domain, modulus: BigInt(modulus) }))
    if (keys.length > 2 ** REGISTRY_DEPTH) throw new Error('Too many signing keys')
    for (const { modulus } of keys) {
      if (modulus.toString(2).length !== KEY_BITS) throw new Error('Signing keys must have 2048 bits')
    }
    const leaves = await Promise.all(
      keys.map(({ domain, modulus }) =>
        hash([...packDomain(domain), ...toLimbs(modulus), ...toLimbs(reductionParameter(modulus))]),
      ),
    )
    const levels = [Array.from({ length: 2 ** REGISTRY_DEPTH }, (_, index) => leaves[index] ?? 0n)]
    for (let depth = 0; depth < REGISTRY_DEPTH; depth++) {
      const below = levels[depth]!
      levels.push(
        await Promise.all(
          Array.from({ length: below.length / 2 }, (_, index) => hash([below[2 * index]!, below[2 * index + 1]!])),
        ),
      )
    }
    return new KeyRegistry(keys, levels)
  }

  get rootHex(): Hex {
    return numberToHex(this.root, { size: 32 })
  }

  /** The keys that may sign for a domain, each with its place in the tree. */
  find(domain: string): { modulus: bigint; index: number; path: bigint[] }[] {
    return this.#keys.flatMap((key, index) =>
      key.domain === domain
        ? [{ modulus: key.modulus, index, path: this.#levels.slice(0, -1).map((level, depth) => level[(index >> depth) ^ 1]!) }]
        : [],
    )
  }
}
