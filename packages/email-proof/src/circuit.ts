import { BackendType, Barretenberg } from '@aztec/bb.js'
import { Noir, type CompiledCircuit } from '@noir-lang/noir_js'
import { bytesToHex, hexToBytes, type Hex } from 'viem'
import type { ProvingPoints } from './prover.ts'

/** Proofs that only another circuit reads. They are faster, but they are not zero-knowledge, so they stay on this device. */
export const INNER = 'noir-recursive-no-zk'

const SETTINGS = { ipaAccumulation: false, optimizedSolidityVerifier: false }
const TARGETS = {
  [INNER]: { ...SETTINGS, oracleHashType: 'poseidon2', disableZk: true },
  evm: { ...SETTINGS, oracleHashType: 'keccak', disableZk: false },
}

export interface CircuitArtifact {
  /** Compressed, in base64. */
  bytecode: string
  verificationKey: string
}

export interface CircuitProof {
  proof: Hex[]
  publicInputs: Hex[]
}

/** One circuit with its saved verification key, which saves about a third of the proving time. */
export class Circuit {
  readonly #api: Barretenberg
  readonly #artifact: CircuitArtifact
  readonly #target: keyof typeof TARGETS

  constructor(api: Barretenberg, artifact: CircuitArtifact, target: keyof typeof TARGETS) {
    this.#api = api
    this.#artifact = artifact
    this.#target = target
  }

  async computeKey(): Promise<{ bytes: Uint8Array; hash: Uint8Array }> {
    const circuit = { name: 'circuit', bytecode: await unzip(this.#artifact.bytecode) }
    return this.#api.circuitComputeVk({ circuit, settings: TARGETS[this.#target] })
  }

  async prove(inputs: Parameters<Noir['execute']>[0]): Promise<CircuitProof> {
    const { witness } = await new Noir(this.#artifact as unknown as CompiledCircuit).execute(inputs)
    const { proof, publicInputs } = await this.#api.circuitProve({
      witness: await unzip(witness),
      circuit: {
        name: 'circuit',
        bytecode: await unzip(this.#artifact.bytecode),
        verificationKey: hexToBytes(this.#artifact.verificationKey as Hex),
      },
      settings: TARGETS[this.#target],
    })
    return { proof: proof.map((field) => bytesToHex(field)), publicInputs: publicInputs.map((field) => bytesToHex(field)) }
  }

  async verify({ proof, publicInputs }: CircuitProof): Promise<boolean> {
    const { verified } = await this.#api.circuitVerify({
      verificationKey: hexToBytes(this.#artifact.verificationKey as Hex),
      publicInputs: publicInputs.map((field) => hexToBytes(field)),
      proof: proof.map((field) => hexToBytes(field)),
      settings: TARGETS[this.#target],
    })
    return verified
  }
}

/** Without `skipSrsInit` the library would download its points from another server. */
export async function startEngine(points: ProvingPoints, options: { threads?: number; backend?: BackendType } = {}): Promise<Barretenberg> {
  const api = await Barretenberg.new({ backend: BackendType.WasmWorker, ...options, skipSrsInit: true })
  try {
    await api.srsInitSrs({ pointsBuf: points.g1, numPoints: points.g1.length / 32, g2Point: points.g2 })
    return api
  } catch (error) {
    await api.destroy()
    throw error
  }
}

async function unzip(data: string | Uint8Array): Promise<Uint8Array> {
  const bytes = typeof data === 'string' ? Uint8Array.from(atob(data), (character) => character.charCodeAt(0)) : data
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
