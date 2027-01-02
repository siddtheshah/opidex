import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Barretenberg } from '@aztec/bb.js'
import { bytesToHex } from 'viem'
import { loadReceiptPoints } from '../src/points.ts'
import { Circuit, INNER, startEngine } from '../src/circuit.ts'
import { circuitSourceHash, withCompiler } from './build-circuit.ts'

const ARTIFACT = new URL('../src/generated/receipt-circuits.json', import.meta.url)
const NAMES = ['receipt', 'refund', 'body', 'join', 'final'] as const

/** Identifies the source that the receipt circuits were built from. */
export const receiptSourceHash = () =>
  circuitSourceHash([
    ...NAMES.flatMap((name) => [`circuits/${name}/Nargo.toml`, `circuits/${name}/src/main.nr`]),
    'circuits/link/Nargo.toml',
    'circuits/link/src/lib.nr',
    'scripts/build-receipt-circuits.ts',
  ])

/** Compiles the receipt circuits in the order in which they name each other, and writes them with their keys. */
async function build(): Promise<void> {
  const api: Barretenberg = await startEngine(await loadReceiptPoints())
  try {
    await withCompiler(async (compile) => {
      const inner = async (name: (typeof NAMES)[number], keys?: Record<string, string>) => {
        const program = await compile(`circuits/${name}`, keys)
        return { ...program, ...(await verificationKey(api, program.bytecode, INNER)) }
      }
      const receipt = await inner('receipt')
      const refund = await inner('refund')
      const body = await inner('body')
      const join = await inner('join', { BODY_KEY: body.keyHash })
      const program = await compile('circuits/final', {
        BODY_KEY: body.keyHash, JOIN_KEY: join.keyHash, RECEIPT_KEY: receipt.keyHash, REFUND_KEY: refund.keyHash,
      })
      const final = { ...program, ...(await verificationKey(api, program.bytecode, 'evm')) }
      const artifact = { sourceHash: await receiptSourceHash(), receipt, refund, body, join, final }
      await mkdir(new URL('.', ARTIFACT), { recursive: true })
      await writeFile(ARTIFACT, `${JSON.stringify(artifact)}\n`)
    })
  } finally {
    await api.destroy()
  }
}

async function verificationKey(api: Barretenberg, bytecode: string, target: 'evm' | typeof INNER) {
  const { bytes, hash } = await new Circuit(api, { bytecode, verificationKey: '0x' }, target).computeKey()
  return { verificationKey: bytesToHex(bytes), keyHash: bytesToHex(hash) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await build()
