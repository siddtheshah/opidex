import { BackendType, Barretenberg, UltraHonkBackend } from '@aztec/bb.js'
import { Noir, type CompiledCircuit } from '@noir-lang/noir_js'
import type { SigningKey } from '@opidex/protocol'
import { bytesToBigInt, bytesToHex, numberToBytes, type Hex } from 'viem'
import circuit from './generated/circuit.json' with { type: 'json' }
import { circuitInputs, type EmailStatement } from './inputs.ts'
import { parseSignedMessage } from './message.ts'
import { KeyRegistry, type FieldHash } from './registry.ts'

/** Public points from a shared setup ceremony. See points.ts. */
export interface ProvingPoints {
  g1: Uint8Array
  g2: Uint8Array
}

/** Makes proofs on this device, so the message never leaves it. Call `stop` to free its memory. */
export class EmailProver {
  readonly #api: Barretenberg
  readonly registry: KeyRegistry

  private constructor(api: Barretenberg, registry: KeyRegistry) {
    this.#api = api
    this.registry = registry
  }

  static async start(keys: readonly SigningKey[], points: ProvingPoints, threads?: number): Promise<EmailProver> {
    const api = await startBarretenberg(threads)
    try {
      await api.srsInitSrs({ pointsBuf: points.g1, numPoints: points.g1.length / 32, g2Point: points.g2 })
      return new EmailProver(api, await KeyRegistry.build(keys, poseidon(api)))
    } catch (error) {
      await api.destroy()
      throw error
    }
  }

  /** @param message The complete original of a message that this email account sent. */
  async prove(message: string, statement: EmailStatement): Promise<Hex> {
    const inputs = await circuitInputs(parseSignedMessage(message), statement, this.registry)
    const { witness } = await new Noir(circuit as unknown as CompiledCircuit).execute(inputs)
    const { proof } = await new UltraHonkBackend(circuit.bytecode, this.#api).generateProof(witness, { verifierTarget: 'evm' })
    return bytesToHex(proof)
  }

  stop(): Promise<void> {
    return this.#api.destroy()
  }
}

/** The value that the contract needs to know which signing keys are valid. */
export async function keyRegistryRoot(keys: readonly SigningKey[]): Promise<Hex> {
  const api = await startBarretenberg(1)
  try {
    return (await KeyRegistry.build(keys, poseidon(api))).rootHex
  } finally {
    await api.destroy()
  }
}

/** Without `skipSrsInit` the library would download its points from another server. */
const startBarretenberg = (threads?: number) =>
  Barretenberg.new({ backend: BackendType.WasmWorker, threads, skipSrsInit: true })

export const poseidon =
  (api: Barretenberg): FieldHash =>
  async (fields) => {
    const { hash } = await api.poseidon2Hash({ inputs: fields.map((field) => numberToBytes(field, { size: 32 })) })
    return bytesToBigInt(hash)
  }
