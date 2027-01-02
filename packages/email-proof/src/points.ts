import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { ProvingPoints } from './prover.ts'

const SOURCE = 'https://aztec-ignition.s3.amazonaws.com/MAIN%20IGNITION/flat'
const DIRECTORY = new URL('../points/', import.meta.url)

interface PointsFile {
  /** Its name at the source. */
  name: string
  savedAs: string
  bytes: number
  sha256: string
}

/** The start of the Aztec Ignition ceremony, which every proof of this kind can share. The hashes pin its content. */
const FILES = {
  g1: { name: 'g1_compressed.dat', savedAs: 'g1_compressed.dat', bytes: 2 ** 18 * 32, sha256: '5107a7926d504236331b4872b7218a1ca18921b5358d894822576e1aeb684934' },
  // Receipt proofs are larger.
  receiptG1: { name: 'g1_compressed.dat', savedAs: 'g1_compressed_large.dat', bytes: 2 ** 21 * 32, sha256: '3e1ac09652ee9df779a4955fb8f7050620c7b1ee7f18566581bd00326b06be37' },
  g2: { name: 'g2.dat', savedAs: 'g2.dat', bytes: 128, sha256: '01797bfc4de5a96f0e516a9ea4537d18786dc30cb991aca4274c95822b69c32f' },
}

/** Reads the public points that proofs need. The first call downloads about 8 MB. */
export const loadProvingPoints = () => loadPoints(FILES.g1)

/** Reads the points for receipt proofs. The first call downloads about 67 MB. */
export const loadReceiptPoints = () => loadPoints(FILES.receiptG1)

async function loadPoints(file: PointsFile): Promise<ProvingPoints> {
  const [g1, g2] = await Promise.all([load(file), load(FILES.g2)])
  return { g1, g2 }
}

async function load({ name, savedAs, bytes, sha256 }: PointsFile): Promise<Uint8Array> {
  const path = new URL(savedAs, DIRECTORY)
  const isValid = (content: Uint8Array) => createHash('sha256').update(content).digest('hex') === sha256
  const saved = await readFile(path).catch(() => null)
  if (saved && isValid(saved)) return new Uint8Array(saved)

  const response = await fetch(`${SOURCE}/${name}`, {
    headers: { range: `bytes=0-${bytes - 1}` },
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`Downloading the proving points failed with status ${response.status}`)
  const content = new Uint8Array(await response.arrayBuffer())
  if (!isValid(content)) throw new Error('The downloaded proving points do not match their pinned hash')
  await mkdir(DIRECTORY, { recursive: true })
  // Renaming is atomic, so a process that starts at the same time never reads half a file.
  const partial = new URL(`${savedAs}.${process.pid}`, DIRECTORY)
  await writeFile(partial, content)
  await rename(partial, path)
  return content
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await loadProvingPoints()
