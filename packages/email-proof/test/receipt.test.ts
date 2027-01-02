import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Barretenberg } from '@aztec/bb.js'
import { Noir, type CompiledCircuit } from '@noir-lang/noir_js'
import { blindEmail } from '@opidex/protocol'
import { type Hex } from 'viem'
import { receiptSourceHash } from '../scripts/build-receipt-circuits.ts'
import { startEngine } from '../src/circuit.ts'
import circuits from '../src/generated/receipt-circuits.json' with { type: 'json' }
import { toBytes } from '../src/inputs.ts'
import { loadProvingPoints } from '../src/points.ts'
import { poseidon } from '../src/prover.ts'
import { HEAD, isFullRefund, parseReceipt } from '../src/receipt.ts'
import { bodyParts, commitReceipt, PART_BLOCKS, receiptInputs, type ReceiptStatement } from '../src/receipt-inputs.ts'
import { KeyRegistry, toLimbs } from '../src/registry.ts'
import { INVOICE_ID, invoiceLink, LocalLink, receiptBody, refundBody, type ReceiptOptions } from './support/receipts.ts'

const EMAIL = 'alex@example.com'
const emailBlinding: Hex = `0x${'07'.repeat(32)}`
const statement: ReceiptStatement = { email: EMAIL, emailBlinding, blindedEmail: blindEmail(EMAIL, emailBlinding), detailsBlinding: 99n }
const link = new LocalLink()
const circuit = new Noir(circuits.receipt as unknown as CompiledCircuit)
const refundCircuit = new Noir(circuits.refund as unknown as CompiledCircuit)
let api: Barretenberg
let registry: KeyRegistry

before(async () => {
  api = await startEngine(await loadProvingPoints(), { threads: 1 })
  registry = await KeyRegistry.build([new LocalLink().signingKey, link.signingKey, { ...new LocalLink().signingKey, domain: 'example.com' }], poseidon(api))
})
after(() => api?.destroy())

async function inputsFor(message: string) {
  const receipt = parseReceipt(message)
  return receiptInputs(receipt, statement, registry, await commitReceipt(receipt.details, statement.detailsBlinding, poseidon(api)))
}
const refuses = (inputs: Parameters<Noir['execute']>[0], reason: RegExp, label?: string, by = circuit) => assert.rejects(by.execute(inputs), { message: reason }, label)

test('the committed receipt circuits were built from their current source', async () => {
  assert.equal(circuits.sourceHash, await receiptSourceHash(), 'run npm run circuit:build')
})

test('a receipt leads to the payment that it states, in the parser and the circuit', async () => {
  const cases: [ReceiptOptions, Partial<ReturnType<typeof parseReceipt>['details']>][] = [
    [{}, { sellerId: '1AbCdEfGhIjKlMnO', kind: 'payment', invoiceId: INVOICE_ID, sellerName: 'Acme', receiptNumber: '1234-5678', amount: 1234n, date: 20270102 }],
    [{ amount: '$1,234,567.89', date: 'September 30, 2026' }, { amount: 123456789n, date: 20260930 }],
    [{ amount: '$0.50', date: 'May 9, 2026', to: `"Alex, A" <${EMAIL}>` }, { amount: 50n, date: 20260509 }],
    [{ amount: '$999.00', number: '0000-0001', seller: '1' }, { amount: 99900n, receiptNumber: '0000-0001', sellerId: '1' }],
    // A name that encoding splits over two lines.
    [{ name: 'Long name '.repeat(15).trim() }, { sellerName: 'Long name '.repeat(15).trim() }],
    [{ name: 'n'.repeat(186) }, { sellerName: 'n'.repeat(186) }],
  ]
  for (const [options, expected] of cases) {
    const message = link.receipt(options)
    const { details } = parseReceipt(message)
    assert.deepEqual({ ...details, ...expected }, details)
    await circuit.execute(await inputsFor(message))
  }
})

test('problems with a receipt are named before proving', async () => {
  const fails = (message: string, reason: RegExp) => assert.rejects(inputsFor(message), { message: reason })
  await fails('hello', /no signature/)
  await fails(link.receipt({ from: 'Link <notifications@links.example>' }), /not a receipt from Link/)
  await fails(link.receipt({ to: 'sam@example.com' }), /different email account/)
  await fails(link.receipt({ to: `${EMAIL}, sam@example.com` }), /exactly one email/)
  await fails(link.receipt({ to: 'alex+shop@example.com' }), /tagged/)
  await fails(link.receipt({ mode: 'test' }), /layout/)
  await fails(link.receipt({ amount: 'CA$12.34' }), /layout/)
  await fails(link.receipt({ amount: '$0.00' }), /amount (?:on this receipt )?is zero/)
  await fails(link.receipt({ name: 'n'.repeat(187) }), /layout/)
  await fails(link.receipt({ name: 'Caf=C3=A9', subject: 'Your =?UTF-8?Q?Caf=C3=A9?= receipt' }), /outside ASCII/)
  await fails(link.receipt({ edit: (body) => body.slice(0, 1500) }), /too short/)
  await fails(link.receipt().replace('01:02:03', '01:02:04'), /does not match/)
})

test('the circuit refuses text that is not a receipt for a live payment', async () => {
  const inputs = await inputsFor(link.receipt())
  // The signature covers the text only through the body proofs, so this circuit can be tried with any text.
  const withBody = (body: string) => ({ ...inputs, head: [...toBytes(body.slice(0, HEAD))] })
  await circuit.execute(withBody(receiptBody()))
  await refuses(withBody(receiptBody({ amount: '$99.99' })), /Wrong receipt details/)
  for (const amount of ['CA$12.34', '$12,34.50', '$1234.50', '$,123.00', '$12.3', '$12.345', '$.50', '$12.34 refunded', '-$12.34', '$1,234,567,890.00']) {
    await refuses(withBody(receiptBody({ amount })), /expected format|Expected a digit|too long/, amount)
  }
  await refuses(withBody(receiptBody({ amount: '$0.00' })), /amount (?:on this receipt )?is zero/)
  for (const date of ['january 2, 2027', 'Smarch 2, 2027', 'January 123, 2027', 'January 2 2027', 'January 2, 27', '2 January 2027']) {
    await refuses(withBody(receiptBody({ date })), /expected format|Expected a digit/, date)
  }
  for (const number of ['123-45678', '1234-567', '1234-56789', '1234 5678']) {
    await refuses(withBody(receiptBody({ number })), /expected format|Expected a digit/, number)
  }
  await refuses(withBody(receiptBody({ mode: 'test' })), /expected format/)
  for (const seller of ['', 'a'.repeat(32), 'abc-d']) await refuses(withBody(receiptBody({ seller })), /merchant ID|expected format/, seller)
  await refuses(withBody(receiptBody({ name: '' })), /no name/)
  await refuses(withBody(receiptBody({ name: 'Other' })), /subject has another name/)
  await refuses(withBody(receiptBody({ name: 'Acme\rEvil' })), /expected format/)
  for (const invoice of ['', 'A B', 'x'.repeat(41)]) {
    await refuses(withBody(receiptBody({ invoice })), /invoice link/, invoice)
  }
  // Of two links, only the first can be used. Stripe's limit for invoice numbers keeps a seller from adding one.
  const twoLinks = receiptBody({ invoice: `A (Download) (${invoiceLink({ seller: 'Victim' })}` })
  await refuses(withBody(twoLinks), /Wrong receipt details/)
  for (const [from, to] of [
    ['text/plain', 'text/html'], ['quoted-printable', 'base64'], ['Payment method', 'Refund method'], ['You=E2=80=99ll see a charge', 'You=E2=80=99ll see a refund'],
    ['Receipt number', 'Credit note number'], ['Date\r\n', 'Date\r\n\r\n'], ['Receipt number\r\n', 'Receipt number\r\nvoid'],
  ] as const) await refuses(withBody(receiptBody({ edit: undefined }).replace(from, to)), /expected format/, to)
  await refuses(withBody('\0'.repeat(HEAD)), /.+/)
})

/** Signs headers that Link would not, to try the checks behind the signature. */
function signedHeader(header: string) {
  const signature = toLimbs(BigInt(`0x${link.signHeader(header).toString('hex')}`)).map(String)
  const signature_index = header.lastIndexOf('dkim-signature:')
  return {
    header: { storage: [...toBytes(header.padEnd(1024, '\0'))], len: header.length }, signature,
    from_index: header.indexOf('from:'), to_index: header.indexOf('\r\nto:') + 2, email_index: header.lastIndexOf(EMAIL),
    signature_index, body_hash_index: header.indexOf('; bh=', signature_index),
  }
}

test('a refund leads to the payment it returns, in the parser and the circuit', async () => {
  const payment = parseReceipt(link.receipt()).details
  const cases: [ReceiptOptions, object][] = [
    [{}, { kind: 'refund', sellerId: '1AbCdEfGhIjKlMnO', sellerName: 'Acme', receiptNumber: '8765-4321', invoiceId: INVOICE_ID, amount: 1234n, date: 20270105 }],
    [{ amount: '$1,234,567.89', date: 'September 30, 2026' }, { amount: 123456789n, date: 20260930 }],
    [{ name: 'n'.repeat(186) }, { sellerName: 'n'.repeat(186) }],
    [{ seller: '1' }, { sellerId: '1' }],
    // A seller's name cannot imitate what follows it.
    [{ name: 'Acme $9.00 Refunded on May 1, 2026 (invoice' }, { amount: 1234n, date: 20270105 }],
    [{ name: 'Acme #1111-1111' }, { sellerName: 'Acme #1111-1111', receiptNumber: '8765-4321' }],
  ]
  for (const [options, expected] of cases) {
    const message = link.refund(options)
    const { details } = parseReceipt(message)
    assert.deepEqual({ ...details, ...expected }, details)
    await refundCircuit.execute(await inputsFor(message))
  }
  const refund = parseReceipt(link.refund()).details
  assert.equal(isFullRefund(refund, payment), true)
  assert.equal(isFullRefund(payment, refund), false)
  assert.equal(isFullRefund(payment, payment), false)
  const others = [{ amount: '$12.33' }, { seller: '1Other' }, { link: `acct_1AbCdEfGhIjKlMnO,_${'x'.repeat(31)},1`.padEnd(75, '.') }]
  for (const options of others) assert.equal(isFullRefund(parseReceipt(link.refund(options)).details, payment), false)
})

test('a payment cannot be shown as a refund, or the other way around', async () => {
  await refuses(await inputsFor(link.receipt()), /expected format/, 'a payment', refundCircuit)
  await refuses(await inputsFor(link.refund()), /expected format/, 'a refund')
  const { details } = parseReceipt(link.refund())
  const asPayment = await commitReceipt({ ...details, kind: 'payment' }, statement.detailsBlinding, poseidon(api))
  await refuses({ ...(await inputsFor(link.refund())), receipt_commitment: String(asPayment) }, /Wrong receipt details/, '', refundCircuit)
})

test('problems with a refund are named before proving, and the circuit refuses them too', async () => {
  const inputs = await inputsFor(link.refund())
  const withBody = (body: string) => ({ ...inputs, head: [...toBytes(body.slice(0, HEAD))] })
  await refundCircuit.execute(withBody(refundBody()))
  const fixed = [
    ['7bit', 'quoted-printable'], ['7bit', 'base64'], ['text/plain', 'text/html'], ['Refund from', 'Payment to'], ['Refunded on', 'Requested on'],
    ['Download invoice', 'Download credit note'], ['stripe-images', 'other-images'], ['/live_', '/test_'], ['\r\nLink\r\n', '\r\n'],
  ] as const
  for (const [from, to] of fixed) {
    const edit = (body: string) => body.replace(from, to)
    await refuses(withBody(edit(refundBody())), /expected format/, to, refundCircuit)
    assert.throws(() => parseReceipt(link.refund({ edit })), /layout/, to)
  }
  for (const options of [{ amount: 'CA$12.34' }, { amount: '-$12.34' }, { amount: '$1234.50' }, { date: 'Smarch 2, 2027' }]) {
    await refuses(withBody(refundBody(options)), /expected format|Expected a digit|too long/, JSON.stringify(options), refundCircuit)
    assert.throws(() => parseReceipt(link.refund(options)), /layout/)
  }
  await refuses(withBody(refundBody({ amount: '$0.00' })), /is zero/, '', refundCircuit)
  await refuses(withBody(refundBody({ amount: '$99.99' })), /Wrong receipt details/, '', refundCircuit)
  await refuses(withBody(refundBody({ name: 'Other' })), /subject has another name/, '', refundCircuit)
  assert.throws(() => parseReceipt(link.refund({ subject: 'Your refund from Other #8765-4321' })), /not the one in its subject/)

  // Headers that Link would not write.
  const { header } = parseReceipt(link.refund())
  const withSubject = (subject: string) => ({ ...inputs, ...signedHeader(header.replace(/subject:[^\r]*/, `subject:${subject}`)) })
  await refundCircuit.execute(withSubject('Your refund from Acme #8765-4321'))
  for (const end of ['#8765-432', '#87654-321', '#8765-4321 ', '8765-4321', '#8765-432a', '']) {
    await refuses(withSubject(`Your refund from Acme ${end}`), /another name|Expected a digit|expected format|Not the end/, end, refundCircuit)
  }
  await refuses(withSubject('Your refund from  #8765-4321'), /no name/, '', refundCircuit)
  await refuses(withSubject('Your refund from Acme #1111-1111'), /Wrong receipt details/, '', refundCircuit)
})

test('the invoice comes only from a link of the same merchant in the known format', async () => {
  const seller = '1AbCdEfGhIjKlMnO'
  const links = [
    `acct_1Other,_${INVOICE_ID},1`, `acct_${seller}x,_${INVOICE_ID},1`, `acct_${seller},x${INVOICE_ID},1`, `acct_${seller},_${INVOICE_ID}5,1`,
    `acct_${seller},_${INVOICE_ID.slice(1)},1`, `acct_${seller},_${INVOICE_ID.slice(1)}-,1`, `user_${seller},_${INVOICE_ID},1`,
  ].map((text) => text.padEnd(75, '.'))
  const payment = await inputsFor(link.receipt())
  const refund = await inputsFor(link.refund())
  for (const text of links) {
    for (const message of [link.receipt({ link: text }), link.refund({ link: text })]) assert.throws(() => parseReceipt(message), /link to the invoice/)
    await refuses({ ...payment, head: [...toBytes(receiptBody({ link: text }).slice(0, HEAD))] }, /invoice link/, text)
    await refuses({ ...refund, head: [...toBytes(refundBody({ link: text }).slice(0, HEAD))] }, /invoice link/, text, refundCircuit)
  }
  // "*" stands for no value, and would otherwise read like the "A" it replaces.
  for (const [inputs, body, by] of [[payment, receiptBody(), circuit], [refund, refundBody(), refundCircuit]] as const) {
    const at = body.replaceAll('=\r\n', '').indexOf('/live_')
    const text = body.replaceAll('=\r\n', '')
    const index = text.indexOf('A', at + 60)
    assert.ok(index < at + 6 + 76)
    await by.execute({ ...inputs, head: [...toBytes(text.slice(0, HEAD))] })
    await refuses({ ...inputs, head: [...toBytes(`${text.slice(0, index)}*${text.slice(index + 1)}`.slice(0, HEAD))] }, /invoice link/, 'not base64', by)
  }
  const short = `acct_${seller},_${INVOICE_ID}`
  await refuses({ ...refund, head: [...toBytes(refundBody({ link: short }).slice(0, HEAD))] }, /invoice link/, 'short', refundCircuit)
})

test('a seller cannot pass off its name or descriptor as another part of the receipt', async () => {
  const fake = '$9,999.00 Receipt number 9999-9999 (https://pay.stripe.com/invoice/acct_Victim/live_x'
  for (const options of [{ name: fake }, { descriptor: fake }, { name: '$9,999.00' }]) {
    const message = link.receipt(options)
    const { details } = parseReceipt(message)
    assert.deepEqual([details.amount, details.receiptNumber, details.sellerId], [1234n, '1234-5678', '1AbCdEfGhIjKlMnO'])
    await circuit.execute(await inputsFor(message))
  }

  // A name with line breaks that fills in a whole receipt of its own. Its subject shows what it is.
  const victim = receiptBody({ seller: 'Victim', amount: '$9,999.00' })
  const name = victim.slice(victim.indexOf('Acme'), victim.indexOf('Need support')).replaceAll('=\r\n', '')
  const edit = () => receiptBody().replace('Acme\r\n', `${name}\r\n`)
  await assert.rejects(inputsFor(link.receipt({ edit, subject: `Your ${name.replaceAll('\r\n', ' ').slice(0, 200)} receipt` })), /not the one in its subject/)
  const inputs = await inputsFor(link.receipt({ subject: 'Your Acme receipt' }))
  const spoofed = parseReceipt(link.receipt({ edit }))
  const header = spoofed.header.replace('Your Acme receipt', 'Your Acme $9,999.00 receipt')
  await refuses({
    ...inputs, ...signedHeader(header), head: [...toBytes(spoofed.body.slice(0, HEAD))],
  }, /subject has another name/)
})

test('the circuit refuses altered headers, signers and positions', async () => {
  const message = link.receipt({ name: '; bh=3DAAAA'.replace('=3D', '=') })
  const inputs = await inputsFor(message)
  const { header } = parseReceipt(message)
  await circuit.execute(inputs)
  const at = (text: string) => header.indexOf(text)
  await refuses({ ...inputs, blinded_email: blindEmail('sam@example.com', emailBlinding) }, /Wrong email/)
  await refuses({ ...inputs, receipt_commitment: '1' }, /Wrong receipt details/)
  await refuses({ ...inputs, details_blinding: '1' }, /Wrong receipt details/)
  await refuses({ ...inputs, registry_root: '1' }, /Unknown signing key/)
  await refuses({ ...inputs, registry_index: 0 }, /Unknown signing key/)
  await refuses({ ...inputs, from_index: at('reply-to:') }, /Wrong header field/)
  await refuses({ ...inputs, to_index: at('to:Link') }, /Not the start of a header field/)
  // The seller can write in the subject, but not in the signature field.
  await refuses({ ...inputs, body_hash_index: at('; bh=A') }, /outside the signature field/)
  await refuses({ ...inputs, signature_index: at('subject:') }, /Wrong header field/)
  await refuses({ ...inputs, body_hash_index: at('; h=') }, /Expected the body hash/)

  const signed = (text: string, base = inputs) => ({ ...base, ...signedHeader(text) })
  await circuit.execute(signed(header))
  await refuses(signed(header.replace('from:Link <notifications@link.com>', 'from:Link <somebody@link.com>     ')), /Wrong header field/)
  await refuses(signed(header.replace('from:Link <notifications@link.com>', 'from:Link <notifications@link.com>x')), /Not the end/)
  await refuses(signed(header.replace('\r\nto:', '\r\nto:sam@example.com\r\nto:')), /one field with this name|does not end|Not the/)
  await refuses(signed(`${header}\r\nx:y`), /not the last one/)
  const plain = parseReceipt(link.receipt()).header
  const plainInputs = await inputsFor(link.receipt())
  const signedPlain = (from: RegExp, to: string) => signed(plain.replace(from, to), plainInputs)
  await refuses(signedPlain(/; bh=./, '; bh=*'), /not base64/)
  await refuses(signedPlain(/(; bh=.{42})./, '$1B'), /not base64/)
  await refuses(signedPlain(/(; bh=.{10})./, '$1'), /wrong length/)
})

test('the body proofs continue from the receipt to the signed hash', async () => {
  const message = link.receipt({ rest: PART_BLOCKS * 64 + 5000 })
  const receipt = parseReceipt(message)
  const { returnValue } = await circuit.execute(await inputsFor(message))
  const [state, signedHash] = returnValue as [string[], string[]]
  const body = new Noir(circuits.body as unknown as CompiledCircuit)
  const parts = bodyParts(receipt.body)
  assert.equal(parts.length, 2)
  let current = state
  for (const part of parts) current = (await body.execute({ start: current, join_key: '1', ...part })).returnValue as string[]
  assert.deepEqual(current, signedHash)
  const noBlocks = await body.execute({ start: state, join_key: '1', ...parts[0]!, count: 0 })
  assert.deepEqual(noBlocks.returnValue, state)
  await assert.rejects(body.execute({ start: state, join_key: '1', ...parts[0]!, count: PART_BLOCKS + 1 }), /Too many blocks/)
})

test('every length of the last block is padded as SHA-256 requires', async () => {
  const body = new Noir(circuits.body as unknown as CompiledCircuit)
  const base = receiptBody({ rest: 100 })
  for (const length of [54, 55, 56, 63, 64, 65]) {
    const text = base.padEnd(4096 + length - 2, 'y') + '\r\n'
    const message = link.receipt({ edit: () => text })
    const [state, signedHash] = (await circuit.execute(await inputsFor(message))).returnValue as [string[], string[]]
    const [part] = bodyParts(text)
    assert.deepEqual((await body.execute({ start: state, join_key: '1', ...part! })).returnValue, signedHash, String(length))
  }
})
