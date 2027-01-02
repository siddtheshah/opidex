// Times a zero-knowledge proof of hashing an email body of 158,071 bytes (the real receipt has 157,920), in 5 linked parts merged into one proof.
// Uses random data. Run from a checkout of opidex after `npm ci`: CRS_PATH=<folder for the setup points> node packages/email-proof/bench/receipt-hash.mjs [--wasm]
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = process.cwd()
const need = createRequire(join(root, 'packages/email-proof/package.json'))
const load = async (name) => import(need.resolve(name))
const { compile, createFileManager } = await load('@noir-lang/noir_wasm')
const { Noir } = await load('@noir-lang/noir_js')
const { Barretenberg, BackendType, UltraHonkBackend } = await load('@aztec/bb.js')
const bb = join(root, 'node_modules/@aztec/bb.js/build', `${arch() === 'x64' ? 'amd64' : 'arm64'}-${platform() === 'darwin' ? 'macos' : 'linux'}`, 'bb')
const work = mkdtempSync(join(tmpdir(), 'receipt-bench-'))
const PARTS = 5, BLOCKS = 494, TARGET = 'noir-recursive-no-zk'
const START = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
const time = process.platform === 'darwin' ? ['-l'] : ['-v']
function run(label, args) {
  const begin = Date.now()
  const wrap = existsSync('/usr/bin/time')
  const p = spawnSync(wrap ? '/usr/bin/time' : bb, wrap ? [...time, bb, ...args] : args, { encoding: 'utf8' })
  if (p.status !== 0) throw new Error(`${label} failed: ${(p.stderr || String(p.error)).slice(-600)}`)
  const mac = p.stderr.match(/(\d+)\s+maximum resident/), linux = p.stderr.match(/Maximum resident[^:]*: (\d+)/)
  const gb = mac ? mac[1] / 1e9 : linux ? linux[1] / 1e6 : NaN
  const s = (Date.now() - begin) / 1000
  console.log(`${label}: ${s.toFixed(1)} s, ${gb.toFixed(2)} GB`)
  return s
}
async function circuit(name, source) {
  const d = join(work, name); mkdirSync(join(d, 'src'), { recursive: true })
  writeFileSync(join(d, 'Nargo.toml'), `[package]\nname = "${name}"\ntype = "bin"\nauthors = [""]\n[dependencies]\n`)
  writeFileSync(join(d, 'src/main.nr'), source)
  const { program } = await compile(createFileManager(d)); writeFileSync(join(d, 'c.json'), JSON.stringify(program))
  return { d, program }
}
const fields = (path) => { const b = readFileSync(path); return Array.from({ length: b.length / 32 }, (_, i) => '0x' + b.subarray(i * 32, i * 32 + 32).toString('hex')) }
try {
  console.log(`${cpus()[0].model}, ${cpus().length} threads, ${(totalmem() / 1e9).toFixed(0)} GB`)
  const part = await circuit('part', `use std::hash::sha256_compression;
fn main(start: pub [u32; 8], blocks: [[u32; 16]; ${BLOCKS}]) -> pub [u32; 8] {
  let mut s = start; for i in 0..${BLOCKS} { s = sha256_compression(blocks[i], s); } s }`)
  const message = randomBytes(PARTS * BLOCKS * 64 - 9)
  const total = PARTS * BLOCKS * 64
  // Standard SHA-256 padding. The size fits the blocks exactly.
  const padded = Buffer.alloc(total); message.copy(padded); padded[message.length] = 0x80; padded.writeUInt32BE(message.length * 8, total - 4)
  const used = Math.ceil((message.length + 9) / 64); if (used * 64 !== total) throw new Error(`padding needs ${used} blocks`)
  run('verification key, part (once only)', ['write_vk', '-b', join(part.d, 'c.json'), '-o', part.d, '-t', TARGET])
  let state = START, partSeconds = 0; const proofs = [], pubs = []; let witness
  for (let i = 0; i < PARTS; i++) {
    const at = (b, w) => padded.readUInt32BE((i * BLOCKS + b) * 64 + w * 4)
    const blocks = Array.from({ length: BLOCKS }, (_, b) => Array.from({ length: 16 }, (_, w) => at(b, w)))
    const r = await new Noir(part.program).execute({ start: state, blocks }); witness = r.witness
    const out = join(work, `p${i}`); mkdirSync(out); writeFileSync(join(out, 'w.gz'), witness)
    partSeconds += run(`part ${i + 1}`, ['prove', '-b', join(part.d, 'c.json'), '-w', join(out, 'w.gz'), '-k', join(part.d, 'vk'), '-o', out, '-t', TARGET])
    proofs.push(fields(join(out, 'proof'))); pubs.push(fields(join(out, 'public_inputs'))); state = r.returnValue.map(Number)
  }
  const digest = state.map((x) => x.toString(16).padStart(8, '0')).join('')
  if (digest !== createHash('sha256').update(message).digest('hex')) throw new Error('wrong hash')
  const vk = fields(join(part.d, 'vk')), h = fields(join(part.d, 'vk_hash'))[0]
  const merge = (k) => circuit(`merge${k}`, `fn main(vk: [Field; ${vk.length}], h: pub Field, proofs: [[Field; ${proofs[0].length}]; ${k}], pubs: [[Field; 16]; ${k}]) -> pub [Field; 8] {
  for i in 0..${k} { std::verify_proof_with_type(vk, proofs[i], pubs[i], h, 0); }
  for i in 1..${k} { for j in 0..8 { assert(pubs[i][j] == pubs[i - 1][j + 8]); } }
  let mut out = [0; 8]; for j in 0..8 { out[j] = pubs[${k} - 1][j + 8]; } out }`)
  const all = await merge(PARTS); const w = (await new Noir(all.program).execute({ vk, h, proofs, pubs })).witness
  writeFileSync(join(all.d, 'w.gz'), w)
  const files = ['-b', join(all.d, 'c.json'), '-w', join(all.d, 'w.gz')]
  run('verification key, merge (once only)', ['write_vk', '-b', join(all.d, 'c.json'), '-o', all.d, '-t', 'evm'])
  const mergeSeconds = run('merge 5 parts', ['prove', ...files, '-k', join(all.d, 'vk'), '-o', all.d, '-t', 'evm'])
  run('verify', ['verify', '-p', join(all.d, 'proof'), '-i', join(all.d, 'public_inputs'), '-k', join(all.d, 'vk'), '-t', 'evm'])
  console.log(`TOTAL command line: ${(partSeconds + mergeSeconds).toFixed(1)} s`)
  if (process.argv.includes('--wasm')) {
    // The same engine that a browser runs, limited to 4 GB.
    const two = await merge(2); const w2 = (await new Noir(two.program).execute({ vk, h, proofs: proofs.slice(0, 2), pubs: pubs.slice(0, 2) })).witness
    const crs = process.env.CRS_PATH
    const g1 = new Uint8Array(readFileSync(join(crs, 'bn254_g1_compressed.dat')).subarray(0, 2 ** 22 * 32))
    const { g2 } = await (await import(pathToFileURL(join(root, 'packages/email-proof/src/points.ts')).href)).loadProvingPoints()
    for (const [label, program, wit, verifierTarget] of [['part', part.program, witness, TARGET], ['merge 2', two.program, w2, TARGET]]) {
      const api = await Barretenberg.new({ backend: BackendType.WasmWorker, skipSrsInit: true })
      await api.srsInitSrs({ pointsBuf: g1, numPoints: g1.length / 32, g2Point: g2 })
      const begin = Date.now(); await new UltraHonkBackend(program.bytecode, api).generateProof(wit, { verifierTarget })
      console.log(`browser engine, ${label}: ${((Date.now() - begin) / 1000).toFixed(1)} s`); await api.destroy()
    }
  }
} finally { rmSync(work, { recursive: true, force: true }) }
