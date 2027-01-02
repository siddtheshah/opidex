import { type BackendType, type Barretenberg } from '@aztec/bb.js'
import type { SigningKey } from '@opidex/protocol'
import { bytesToHex, hexToBytes, numberToHex, type Hex } from 'viem'
import { Circuit, INNER, startEngine, type CircuitProof } from './circuit.ts'
import circuits from './generated/receipt-circuits.json' with { type: 'json' }
import { poseidon, type ProvingPoints } from './prover.ts'
import { parseReceipt, type ReceiptDetails } from './receipt.ts'
import { bodyParts, commitReceipt, receiptInputs, type ReceiptStatement } from './receipt-inputs.ts'
import { KeyRegistry } from './registry.ts'

export { commitReceipt, type ReceiptStatement } from './receipt-inputs.ts'
export { isFullRefund, parseReceipt, type ReceiptDetails, type SignedReceipt } from './receipt.ts'

export interface ReceiptProof extends CircuitProof {
  /** What the commitment in the proof hides. */
  details: ReceiptDetails
}

/** A proof about one stretch of the body, and which circuit made it. */
interface Part extends CircuitProof {
  circuit: 'body' | 'join'
}

const JOIN_KEY = circuits.join.keyHash as Hex

/**
 * Proves that Link signed a receipt or refund to an email account, without showing it. Several smaller proofs are
 * merged into one, because a browser cannot hold the whole body at once. Call `stop` to free its memory.
 */
export class ReceiptProver {
  readonly #api: Barretenberg
  readonly registry: KeyRegistry

  private constructor(api: Barretenberg, registry: KeyRegistry) {
    this.#api = api
    this.registry = registry
  }

  static async start(
    keys: readonly SigningKey[],
    points: ProvingPoints,
    options?: { threads?: number; backend?: BackendType },
  ): Promise<ReceiptProver> {
    const api = await startEngine(points, options)
    try {
      return new ReceiptProver(api, await KeyRegistry.build(keys, poseidon(api)))
    } catch (error) {
      await api.destroy()
      throw error
    }
  }

  /** @param message The complete original of the receipt or refund. */
  async prove(message: string, statement: ReceiptStatement): Promise<ReceiptProof> {
    const receipt = parseReceipt(message)
    const commitment = await commitReceipt(receipt.details, statement.detailsBlinding, poseidon(this.#api))
    const inputs = await receiptInputs(receipt, statement, this.registry, commitment)
    const first = receipt.details.kind === 'payment' ? 'receipt' : 'refund'
    const head = await new Circuit(this.#api, circuits[first], INNER).prove(inputs)

    const body = new Circuit(this.#api, circuits.body, INNER)
    const state = head.publicInputs.slice(3, 11)
    const parts: Part[] = []
    for (const part of bodyParts(receipt.body)) {
      const start = parts.length ? endOf(parts.at(-1)!) : state
      parts.push({ circuit: 'body', ...(await body.prove({ start, join_key: JOIN_KEY, ...part })) })
    }
    const rest = await this.#merge(parts)

    const proof = await new Circuit(this.#api, circuits.final, 'evm').prove({
      receipt_verification_key: keyFields(first),
      receipt_key: circuits[first].keyHash,
      receipt_proof: head.proof,
      rest_verification_key: keyFields(rest.circuit),
      rest_key: circuits[rest.circuit].keyHash,
      rest_proof: rest.proof,
      state,
      body_hash: endOf(rest),
      registry_root: numberToHex(this.registry.root),
      blinded_email: statement.blindedEmail,
      receipt_commitment: numberToHex(commitment),
    })
    return { ...proof, details: receipt.details }
  }

  verify(proof: CircuitProof): Promise<boolean> {
    return new Circuit(this.#api, circuits.final, 'evm').verify(proof)
  }

  stop(): Promise<void> {
    return this.#api.destroy()
  }

  /** Merges neighbors in pairs until one proof is left. */
  async #merge(parts: readonly Part[]): Promise<Part> {
    const join = new Circuit(this.#api, circuits.join, INNER)
    let level = [...parts]
    while (level.length > 1) {
      const next: Part[] = []
      for (let index = 0; index < level.length; index += 2) {
        const first = level[index]!
        const second = level[index + 1]
        if (!second) {
          next.push(first)
          continue
        }
        const inputs = { start: startOf(first), join_key: JOIN_KEY, first: child(first), second: child(second) }
        next.push({ circuit: 'join', ...(await join.prove(inputs)) })
      }
      level = next
    }
    return level[0]!
  }
}

const startOf = ({ publicInputs }: CircuitProof) => publicInputs.slice(0, 8)
const endOf = ({ publicInputs }: CircuitProof) => publicInputs.slice(9, 17)

const child = (part: Part) => ({
  verification_key: keyFields(part.circuit),
  key: circuits[part.circuit].keyHash,
  proof: part.proof,
  start: startOf(part),
  end: endOf(part),
})

/** A verification key as the circuits read it: 32 bytes for each field. */
export function keyFields(name: 'receipt' | 'refund' | 'body' | 'join'): Hex[] {
  const bytes = hexToBytes(circuits[name].verificationKey as Hex)
  return Array.from({ length: bytes.length / 32 }, (_, index) => bytesToHex(bytes.subarray(index * 32, index * 32 + 32)))
}
