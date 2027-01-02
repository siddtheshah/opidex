// Complete receipt proofs. They take minutes and up to 3 GB of memory, so `npm test` leaves them out.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { BackendType, type Barretenberg } from '@aztec/bb.js'
import { blindEmail } from '@opidex/protocol'
import { numberToHex, type Hex } from 'viem'
import { Circuit, INNER, startEngine, type CircuitProof } from '../src/circuit.ts'
import circuits from '../src/generated/receipt-circuits.json' with { type: 'json' }
import { loadReceiptPoints } from '../src/points.ts'
import { poseidon } from '../src/prover.ts'
import { bodyParts, PART_BLOCKS, receiptInputs } from '../src/receipt-inputs.ts'
import { parseReceipt } from '../src/receipt.ts'
import { commitReceipt, keyFields, ReceiptProver, type ReceiptStatement } from '../src/receipt-prover.ts'
import { LocalLink } from './support/receipts.ts'

const EMAIL = 'alex@example.com'
const emailBlinding: Hex = `0x${'07'.repeat(32)}`
const statement: ReceiptStatement = { email: EMAIL, emailBlinding, blindedEmail: blindEmail(EMAIL, emailBlinding), detailsBlinding: 99n }
// The command line engine, which is about four times faster than the one in browsers.
const options = { backend: BackendType.NativeUnixSocket }
const link = new LocalLink()
let api: Barretenberg
let prover: ReceiptProver

before(async () => {
  const points = await loadReceiptPoints()
  api = await startEngine(points, options)
  prover = await ReceiptProver.start([link.signingKey], points, options)
})
after(async () => {
  await api?.destroy()
  await prover?.stop()
})

test('a receipt with a long body gives one proof, which shows only the three public values', async () => {
  const message = link.receipt({ rest: 2 * PART_BLOCKS * 64 + 5000 })
  const proof = await prover.prove(message, statement)
  const commitment = await commitReceipt(parseReceipt(message).details, statement.detailsBlinding, poseidon(api))
  assert.deepEqual(proof.publicInputs, [prover.registry.rootHex, statement.blindedEmail, numberToHex(commitment, { size: 32 })])
  assert.equal(await prover.verify(proof), true)
  for (const index of [0, 1, 2]) {
    const publicInputs = proof.publicInputs.with(index, numberToHex(1, { size: 32 }))
    assert.equal(await prover.verify({ ...proof, publicInputs }), false)
  }
})

test('a refund gives the same kind of proof, for its own details', async () => {
  const message = link.refund()
  const proof = await prover.prove(message, statement)
  const { details } = parseReceipt(message)
  assert.equal(details.kind, 'refund')
  assert.deepEqual(proof.details, details)
  assert.equal(proof.publicInputs[2], numberToHex(await commitReceipt(details, 99n, poseidon(api)), { size: 32 }))
  assert.equal(await prover.verify(proof), true)
  const asPayment = numberToHex(await commitReceipt({ ...details, kind: 'payment' }, 99n, poseidon(api)), { size: 32 })
  assert.equal(await prover.verify({ ...proof, publicInputs: proof.publicInputs.with(2, asPayment) }), false)
})

test('the merged proof fails unless both inner proofs are genuine and belong together', async () => {
  const receipt = parseReceipt(link.receipt())
  const commitment = await commitReceipt(receipt.details, 99n, poseidon(api))
  const receiptCircuit = new Circuit(api, circuits.receipt, INNER)
  const head = await receiptCircuit.prove(await receiptInputs(receipt, statement, prover.registry, commitment))
  const state = head.publicInputs.slice(3, 11)
  const body = new Circuit(api, circuits.body, INNER)
  const join_key = circuits.join.keyHash
  const [part] = bodyParts(receipt.body)
  const rest = await body.prove({ start: state, join_key, ...part! })
  // The start of this receipt is real, but what follows is not what Link signed.
  const otherRest = await body.prove({ start: state, join_key, ...part!, count: 1 })

  const final = new Circuit(api, circuits.final, 'evm')
  const inputs = {
    receipt_verification_key: keyFields('receipt'), receipt_key: circuits.receipt.keyHash, receipt_proof: head.proof,
    rest_verification_key: keyFields('body'), rest_key: circuits.body.keyHash, rest_proof: rest.proof,
    state, body_hash: rest.publicInputs.slice(9, 17),
    registry_root: prover.registry.rootHex, blinded_email: statement.blindedEmail, receipt_commitment: numberToHex(commitment),
  }
  /** The engine may refuse to make a false proof, or make one that does not pass. */
  const passes = async (change: Partial<typeof inputs>) => {
    let proof: CircuitProof
    try {
      proof = await final.prove({ ...inputs, ...change })
    } catch {
      return false
    }
    return final.verify(proof)
  }
  assert.equal(await passes({}), true)
  assert.equal(await passes({ receipt_commitment: '0x01' }), false, 'another payment')
  assert.equal(await passes({ rest_proof: otherRest.proof, body_hash: otherRest.publicInputs.slice(9, 17) }), false, 'another body')
  assert.equal(await passes({ rest_proof: otherRest.proof }), false, 'a proof about another body')
  assert.equal(await passes({ rest_verification_key: keyFields('join') }), false, "another circuit's key")
  // Everything here is genuine except the name of the key, so only the link between a key and its hash can fail.
  assert.equal(await passes({ rest_key: circuits.join.keyHash }), false, "a key under another key's hash")
  assert.equal(await passes({ rest_verification_key: keyFields('receipt'), rest_key: circuits.receipt.keyHash }), false, 'an unknown circuit')
  assert.equal(await passes({ receipt_verification_key: keyFields('refund'), receipt_key: circuits.refund.keyHash }), false, 'a payment as a refund')
  assert.equal(await passes({ receipt_key: circuits.refund.keyHash }), false, "a payment under the refund's key")
  assert.equal(await passes({ receipt_verification_key: keyFields('body'), receipt_key: circuits.body.keyHash }), false, 'a first proof from an unknown circuit')
  assert.equal(await passes({ receipt_verification_key: keyFields('body') }), false, 'a receipt key from another circuit')
})
