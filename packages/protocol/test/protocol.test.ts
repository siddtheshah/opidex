import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import {
  amountKindsOf,
  amountsOf,
  arweaveIdFromHex,
  arweaveIdToHex,
  complaintRate,
  deadlineOf,
  deadlineWeekFor,
  decodeCurrency,
  encodeCurrency,
  encodeReviewDocument,
  entityIdFor,
  hashContent,
  normalizeEmail,
  OpidexClient,
  openReport,
  parseReviewDocument,
  paidWeekOf,
  paymentKeyFor,
  ProfileKind,
  ProofType,
  REVIEW_LIMITS,
  roundAmount,
  SEALED_REPORT_BYTES,
  searchProfiles,
  type ProfileTotals,
  type ProfileSearch,
  sealReport,
  type ReportedPayment,
  type ReviewDocument,
} from '../src/index.ts'

const document: ReviewDocument = {
  schema: 'opidex-review/2',
  entityId: entityIdFor('mock', 'acct_1'),
  ticketId: paymentKeyFor('mock', 'pi_1'),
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
  assert.throws(() => parseReviewDocument({ ...document, schema: 'opidex-review/1' }), { message: /Unsupported/ })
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

test('amounts are rounded to one significant digit', () => {
  const rounded = [[1n, 1n], [9n, 9n], [14n, 10n], [15n, 20n], [95n, 100n], [8950n, 9000n], [64500n, 60000n], [128000n, 100000n]] as const
  for (const [exact, expected] of rounded) assert.equal(roundAmount(exact), expected)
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
    const week = paidWeekOf(deadlineWeekFor(BigInt(paidAt)))
    assert.ok(week < paidAt && paidAt <= week + 7 * day)
    assert.equal(new Date(week * 1000).getUTCDay(), 0)
  }
})

test('profiles are searched by complaint rate, without mixing currencies or mocked payments', () => {
  const total = (reviewCount: number, reviewed: bigint, volume: bigint, currency = 'USD', proofType: ProofType = ProofType.StripeReceipt) =>
    ({ reviewCount, reviewed, volume, currency, proofType })
  const profile = (id: string, name: string | null, kind: ProfileKind, ...totals: ProfileTotals['totals']): ProfileTotals =>
    ({ id: `0x${id}`, name, kind, totals, reviewCount: totals.reduce((sum, { reviewCount }) => sum + reviewCount, 0) })
  const { Business, Email, Registered } = ProfileKind
  const mocked = ProofType.MockTransaction
  const profiles = [
    // 3% of dollar sales. Euros and mocked dollars would change the rate if they were mixed in.
    profile('1', 'Northwind Movers', Business, total(2, 300n, 10_000n), total(1, 9000n, 9000n, 'EUR')),
    profile('2', null, Email, total(1, 500n, 0n)),
    profile('3', 'north', Registered, total(3, 200n, 1000n), total(2, 7000n, 0n, 'USD', mocked)),
    profile('4', 'Brightline', Business),
    profile('5', 'small', Registered, total(0, 0n, 10n), total(0, 0n, 0n, 'CHF')),
    profile('6', 'large', Registered, total(0, 0n, 90_000n)),
    profile('7', 'hidden', Registered, total(1, 900n, 0n)),
  ]
  const amounts = { currency: 'USD', mocked: false }
  const find = (search: Partial<ProfileSearch>) =>
    searchProfiles(profiles, { order: 'lowest rate', amounts, ...search }).map(({ id }) => id.slice(2)).join('')
  // Without counted sales, any complaint is the worst rate. Without complaints either, a profile comes last both ways.
  assert.equal(find({}), '6513724')
  assert.equal(find({ order: 'highest rate' }), '7231654')
  assert.equal(find({ maxRate: 0.05 }), '651')
  assert.equal(find({ amounts: { currency: 'EUR', mocked: false }, maxRate: 1 }), '1')
  assert.equal(find({ amounts: { currency: 'USD', mocked: true }, maxRate: Infinity }), '3')
  assert.equal(find({ order: 'most' }), '3127456')
  assert.equal(find({ order: 'fewest' }), '4562713')
  assert.equal(find({ text: ' NORTH ' }), '13')
  assert.equal(find({ text: '@north' }), '3')
  assert.equal(find({ text: 'null' }), '')
  assert.equal(find({ kind: Business }), '14')
  assert.equal(find({ minReviews: 1, maxReviews: 3 }), '172')
  assert.equal(complaintRate(amountsOf(profiles[0]!, amounts)), 0.03)
  assert.deepEqual(amountKindsOf(profiles), [{ currency: 'EUR', mocked: false }, amounts, { currency: 'USD', mocked: true }])
})
