import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import {
  arweaveIdFromHex,
  arweaveIdToHex,
  deadlineOf,
  deadlineWeekFor,
  decodeCurrency,
  encodeCurrency,
  emailLinkKeys,
  encodeReviewDocument,
  entityIdFor,
  hashContent,
  normalizeEmail,
  OpidexClient,
  openReport,
  parseReviewDocument,
  paymentKeyFor,
  ProofType,
  REVIEW_LIMITS,
  SEALED_REPORT_BYTES,
  sealReport,
  type ReportedPayment,
  type ReviewDocument,
} from '../src/index.ts'

const document: ReviewDocument = {
  schema: 'opidex-review/1',
  entityId: entityIdFor('mock', 'acct_1'),
  paymentKey: paymentKeyFor('mock', 'pi_1'),
  title: 'Never arrived',
  body: 'The movers did not show up.',
}

test('keys are separated by kind and source, with no ambiguity between fields', () => {
  assert.notEqual(entityIdFor('mock', 'x'), paymentKeyFor('mock', 'x'))
  assert.notEqual(paymentKeyFor('mock', 'x'), paymentKeyFor('stripe', 'x'))
  assert.notEqual(paymentKeyFor('ab', 'c'), paymentKeyFor('a', 'bc'))
  assert.throws(() => paymentKeyFor('mock', ''), { message: /needs a source and an ID/ })
})

test('a review encodes to the same bytes regardless of key order', () => {
  const reordered = Object.fromEntries(Object.entries(document).reverse()) as unknown as ReviewDocument
  assert.equal(hashContent(encodeReviewDocument(reordered)), hashContent(encodeReviewDocument(document)))
})

test('encoding drops fields outside the public schema', () => {
  const withExtra = { ...document, transactionId: 'pi_1' }
  assert.ok(!new TextDecoder().decode(encodeReviewDocument(withExtra)).includes('transactionId'))
})

test('review documents reject missing, blank and oversized text', () => {
  assert.throws(() => parseReviewDocument({ ...document, title: ' ' }), { message: 'Review title is required' })
  assert.throws(() => parseReviewDocument({ ...document, body: undefined }), { message: 'Review body is required' })
  assert.throws(() => parseReviewDocument({ ...document, body: 'x'.repeat(REVIEW_LIMITS.body + 1) }), {
    message: /longer than 5000/,
  })
  assert.throws(() => parseReviewDocument({ ...document, schema: 'opidex-review/2' }), { message: /Unsupported/ })
})

test('Arweave IDs survive the trip through bytes32', () => {
  for (const byte of ['00', 'fb', 'ff', '3e']) {
    const hex = `0x${byte.repeat(32)}` as const
    assert.equal(arweaveIdToHex(arweaveIdFromHex(hex)), hex)
  }
  assert.throws(() => arweaveIdToHex('too-short'), { message: /Invalid Arweave transaction ID/ })
})

test('currency codes are three uppercase letters', () => {
  assert.equal(decodeCurrency(encodeCurrency('USD')), 'USD')
  assert.throws(() => encodeCurrency('usd'), { message: /Invalid currency code/ })
})

test('a stopped attestor behind a proxy gives a clear error', async (t) => {
  const proxy = createServer((_request, response) => response.writeHead(502).end()).listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => { proxy.closeAllConnections(); proxy.close() })
  await assert.rejects(OpidexClient.connect(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}`), {
    code: 'UNAVAILABLE',
    message: 'The attestor is not available (HTTP 502)',
  })
})

test('every spelling of an email gives one normalized form', () => {
  for (const email of ['alex@example.com', ' Alex@Example.COM ', 'alex+opx-casey@example.com', 'alex+a+b@example.com']) {
    assert.equal(normalizeEmail(email), 'alex@example.com')
  }
  assert.equal(normalizeEmail("a.o'neil@mail.example.co"), "a.o'neil@mail.example.co")
})

test('invalid emails are rejected without repeating them', () => {
  const invalid = [
    '', 'secret', 'secret@', '@example.com', '+secret@example.com', 'secret@localhost', 'a@secret@example.com',
    '.secret@example.com', 'sec..ret@example.com', 'sec ret@example.com', 'sеcret@example.com', 'secret@-example.com',
    `${'s'.repeat(65)}@example.com`,
  ]
  for (const email of invalid) {
    assert.throws(() => normalizeEmail(email), (error: Error) => {
      assert.match(error.message, /^Enter a valid email account/)
      assert.ok(!error.message.includes('secret'))
      return true
    })
  }
})

test('each claim of an email has its own keys', () => {
  const secret = hashContent(new Uint8Array([1]))
  const [first, second] = [emailIdFor('a'), emailIdFor('b')]
  const owner = `0x${'11'.repeat(20)}` as const
  const keys = (id: typeof first, claimNumber: bigint) => Object.values(emailLinkKeys(secret, owner, id, claimNumber))
  assert.deepEqual(keys(first, 1n), keys(first, 1n))
  assert.equal(new Set([...keys(first, 1n), ...keys(first, 2n), ...keys(second, 1n)]).size, 15)
})

const emailIdFor = (text: string) => hashContent(new TextEncoder().encode(text))

const reported: ReportedPayment = {
  paymentKey: paymentKeyFor('mock', 'pi_1'), payerId: emailIdFor('alex'), payeeId: emailIdFor('sam'),
  amount: 42000n, currency: encodeCurrency('USD'), paidAt: 1_796_000_000n, proofType: ProofType.MockTransaction,
}
const seal = (payment = reported) =>
  sealReport(payment, emailIdFor(`secret ${payment.amount}`), 'pi_1', { payer: { email: 'alex@example.com' }, payee: { email: 'sam@example.com' } })

test('a sealed report opens only with the payment ID and the name of one side', async () => {
  const report = await seal()
  assert.equal((report.sealedReport.length - 2) / 2, SEALED_REPORT_BYTES)
  assert.deepEqual(await openReport(report, 'pi_1', { email: 'Alex+x@example.com' }), { ...reported, role: 'payer' })
  assert.deepEqual(await openReport(report, 'pi_1', { email: 'sam@example.com' }), { ...reported, role: 'payee' })
  assert.equal(await openReport(report, 'pi_1', { email: 'eve@example.com' }), null)
  assert.equal(await openReport(report, 'pi_2', { email: 'alex@example.com' }), null)
  assert.equal(await openReport(report, 'pi_1', { merchantId: 'alex@example.com' }), null)
  for (const visible of [reported.paymentKey, reported.payerId, reported.payeeId]) {
    assert.ok(!JSON.stringify(report).includes(visible.slice(2)))
  }
})

test('a report with a false public part is refused', async () => {
  const report = await seal()
  const open = (change: object) => openReport({ ...report, ...change }, 'pi_1', { email: 'alex@example.com' })
  await assert.rejects(open({ deadlineWeek: report.deadlineWeek + 1 }), { message: /does not match its content/ })
  await assert.rejects(open({ mocked: false }), { message: /does not match its content/ })
  await assert.rejects(open({ sealedReport: '0x1234' }), { message: /wrong length/ })
})

test('reviews close 60 days after the payment, at the end of that week', () => {
  const day = 86_400
  for (const paidAt of [0, 1, 3 * day, 3 * day + 1, 1_796_000_000]) {
    const end = deadlineOf(deadlineWeekFor(BigInt(paidAt)))
    assert.equal(end % (7 * day), 0)
    assert.ok(end >= paidAt + 60 * day && end < paidAt + 67 * day)
  }
})
