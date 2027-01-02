import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { after, before, test } from 'node:test'
import { Noir, type CompiledCircuit } from '@noir-lang/noir_js'
import { blindEmail, CLAIM_SUBJECT, type SigningKey } from '@opidex/protocol'
import { numberToHex, type Hex } from 'viem'
import { LocalMail } from '../../../scripts/localnet/mail.ts'
import { circuitSourceHash } from '../scripts/build-circuit.ts'
import circuit from '../src/generated/circuit.json' with { type: 'json' }
import { circuitInputs, type EmailStatement } from '../src/inputs.ts'
import { EmailProver, parseSignedMessage } from '../src/index.ts'
import { loadProvingPoints } from '../src/points.ts'
import { reductionParameter, toLimbs } from '../src/registry.ts'

const EMAIL = 'alex@example.com'
const CODE = 'c0de'.repeat(15) + 'ab'
const subject = CLAIM_SUBJECT + CODE
const blinding: Hex = `0x${'07'.repeat(32)}`
const statement = (email = EMAIL): EmailStatement => ({
  email, blinding, blindedEmail: blindEmail(email, blinding), claimCode: `0x00${CODE}`,
})

const ownKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
const ownModulus = BigInt(`0x${Buffer.from(ownKey.publicKey.export({ format: 'jwk' }).n!, 'base64url').toString('hex')}`)
let mail: LocalMail
let prover: EmailProver
let keys: SigningKey[]

before(async () => {
  mail = await LocalMail.start(['example.com', 'work.example'].map((domain) => ({ email: `x@${domain}`, password: 'x' })))
  // A retired key of the same provider comes first, so finding the right one matters.
  const older = await LocalMail.start([{ email: EMAIL, password: 'x' }])
  keys = [...older.signingKeys, ...mail.signingKeys, { domain: 'example.com', modulus: numberToHex(ownModulus) }]
  prover = await EmailProver.start(keys, await loadProvingPoints())
})
after(() => prover?.stop())

test('the committed circuit was built from its current source', async () => {
  assert.equal(circuit.sourceHash, await circuitSourceHash(), 'run npm run circuit:build')
})

test('every common way to write the sender leads to the same email', async () => {
  for (const [from, name] of [[EMAIL, ''], ['Alex@example.com', 'Alex R'], [EMAIL, 'Zoë, "the" <boss>']] as const) {
    const parsed = parseSignedMessage(await mail.sign(from, { subject, name }))
    assert.equal(parsed.from, EMAIL)
    assert.equal(parsed.header.slice(parsed.emailIndex, parsed.emailIndex + EMAIL.length).toLowerCase(), EMAIL)
    assert.equal(parsed.claimCode, `0x00${CODE}`)
  }
})

test('mistakes that a person can fix are named before proving', async () => {
  const refuses = (message: string, reason: RegExp, about = statement()) =>
    assert.rejects(prover.prove(message, about), { message: reason })
  const message = await mail.sign(EMAIL, { subject })
  await refuses('hello', /no signature/)
  await refuses(message, /different email account/, statement('sam@example.com'))
  await refuses(await mail.sign('alex+shop@example.com', { subject }), /tagged/)
  await refuses(message.replace('from: ', 'from: Eve <eve@example.com>, ').replace('From: ', 'From: eve@example.com, '), /exactly one sender/)
  await refuses(message.replace('d=example.com', 'd=lists.example'), /not from the sender's mail provider/)
  await refuses(message, /different claim/, { ...statement(), claimCode: `0x${'00'.repeat(32)}` })
  await refuses(await mail.sign(EMAIL, { subject: `Re: ${subject}` }), /subject/)
  await refuses(message.replace('claims@opidex.example', 'other@opidex.example'), /does not match this message/)
  await refuses(message.replace(/^DKIM-Signature: v=1; a=rsa-sha256/m, 'DKIM-Signature: v=1; a=rsa-sha1'), /not supported/)
  await refuses(await mail.sign(EMAIL, { subject, name: 'x'.repeat(900) }), /too long/)
  const stranger = await LocalMail.start([{ email: 'eve@unknown.example', password: 'x' }])
  await refuses(await stranger.sign('eve@unknown.example', { subject }), /signing key/, statement('eve@unknown.example'))
})

test('the circuit itself refuses every altered input', async () => {
  const noir = new Noir(circuit as unknown as CompiledCircuit)
  const { registry } = prover
  const valid = async (from = EMAIL, options: { subject: string; name?: string } = { subject }) =>
    circuitInputs(parseSignedMessage(await mail.sign(from, options)), statement(from), registry)
  const inputs = await valid()
  /** Signs headers that a careful provider would not, with a key from the registry. */
  const handmade = (from: string, before = '') => {
    const header = `${before}from:${from}\r\nsubject:${subject}\r\ndkim-signature:v=1; b=`
    const fromIndex = header.lastIndexOf('from:')
    const signature = sign('sha256', Buffer.from(header), ownKey.privateKey)
    const bytes = [...Buffer.from(header)]
    const [own] = registry.find('example.com').filter(({ modulus }) => modulus === ownModulus)
    return {
      ...inputs,
      header: { storage: [...bytes, ...Array<number>(1024 - bytes.length).fill(0)], len: bytes.length },
      signature: toLimbs(BigInt(`0x${signature.toString('hex')}`)).map(String),
      pubkey: { modulus: toLimbs(ownModulus).map(String), redc: toLimbs(reductionParameter(ownModulus)).map(String) },
      from_index: fromIndex, from_length: from.length, email_index: header.lastIndexOf(EMAIL),
      subject_index: header.indexOf('subject:'), registry_index: own!.index, registry_path: own!.path.map(String),
    }
  }
  await noir.execute(inputs)

  const refuses = async (change: Partial<typeof inputs>, reason: string, base = inputs) =>
    assert.rejects(noir.execute({ ...base, ...change }), (error: Error) => {
      assert.match(error.message, new RegExp(reason))
      return true
    })
  await refuses({ blinded_email: blindEmail('sam@example.com', blinding) }, 'Wrong email')
  await refuses({ claim_code: '0x01' }, 'Wrong claim code')
  await refuses({ registry_root: '1' }, 'Unknown signing key')
  await refuses({ registry_index: 0 }, 'Unknown signing key')
  await refuses({ at_index: 3 }, 'Expected @')
  const storage = [...inputs.header.storage]
  storage[inputs.email_index] = 'b'.charCodeAt(0)
  await refuses({ header: { ...inputs.header, storage } }, 'Wrong signature')

  // Someone who adds a second sender proves nothing about that one.
  for (const from of [
    `Mallory <mallory@example.com>, Alex <${EMAIL}>`, `mallory@example.com, <${EMAIL}>`, `Team: Alex <${EMAIL}>`,
    `(Alex <${EMAIL}>`, `"Alex <${EMAIL}>`, `"a\\" , Alex <${EMAIL}>`, `<<${EMAIL}>`,
  ]) {
    await assert.rejects(noir.execute(handmade(from)), /Expected one email|open quote/, from)
  }
  for (const extra of [`from:mallory@example.com\r\n`, `to:x\r\nfrom:mallory@example.com\r\n`]) {
    await assert.rejects(noir.execute(handmade(EMAIL, extra)), /Expected one field with this name/)
  }
  for (const from of [EMAIL, `<${EMAIL}>`, `Alex <${EMAIL}>`, `"R, \\"Al\\" <x@y.z>" <${EMAIL}>`]) await noir.execute(handmade(from))

  // Another provider may not vouch for this domain, even though both keys are registered.
  const [other] = registry.find('work.example')
  await refuses({ registry_index: other!.index, registry_path: other!.path.map(String) }, 'Unknown signing key')

  // An email in the display name is not the sender.
  const spoofed = await valid('mallory@example.com', { subject, name: EMAIL })
  const header = String.fromCharCode(...spoofed.header.storage)
  const victim = { email_index: header.indexOf(EMAIL), email_length: EMAIL.length, at_index: 4, blinded_email: statement().blindedEmail }
  await refuses(victim, 'The email does not end its field', spoofed)
  // Neither is one in the recipient field.
  await refuses({ from_index: header.indexOf('to:') }, 'Wrong header field', spoofed)
  // Part of an email is a different email.
  await refuses({ email_index: inputs.email_index + 1, email_length: EMAIL.length - 1, at_index: 3 }, 'The email|Expected <')
})

test('a signed message gives a complete proof that does not contain the email', async () => {
  const proof = await prover.prove(await mail.sign(EMAIL, { subject, name: 'Alex' }), statement())
  assert.equal(proof.length, 2 + 2 * 9536)
  assert.ok(!Buffer.from(proof.slice(2), 'hex').toString('latin1').includes('alex'))
})
