import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import {
  attestationDomain,
  attestationTypes,
  blindEmail,
  encodeReviewDocument,
  entityIdFor,
  environmentSalt,
  openReport,
  paymentFromJson,
  paymentKeyFor,
  ProofType,
  recordDomain,
  reportTypes,
  type AttestedPayment,
  type EmailClaim,
  type SealedReport,
} from '@opidex/protocol'
import { verifyTypedData, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  AttestorService,
  createAttestorServer,
  createEmailHasher,
  EmailProfileService,
  MockPaymentSource,
  ReportService,
  type EmailProfileRelay,
  type SourceTransaction,
} from '../src/index.ts'

const signer = privateKeyToAccount(generatePrivateKey())
const reviewer = privateKeyToAccount(generatePrivateKey()).address
const contract: Address = `0x${'11'.repeat(20)}`
const chainId = 31337
const entityId = entityIdFor('mock', 'acct_1')
const hashEmail = createEmailHasher(new Uint8Array(32).fill(7))
const START = Date.parse('2026-12-01T00:00:00Z')

const paid = {
  id: 'pi_1', payerEmail: 'alex@example.com', merchantId: 'acct_1', amount: 128000, currency: 'USD', paidAt: '2026-11-14T16:20:00Z', status: 'succeeded',
} satisfies SourceTransaction

function setup() {
  const stored: Uint8Array[] = []
  const clock = { now: START }
  const service = new AttestorService({
    signer, chainId, contract, emailId: hashEmail,
    source: new MockPaymentSource(
      [{ id: 'acct_1', name: 'Northwind Movers' }, { id: 'acct_2', name: 'Brightline' }],
      [paid, { ...paid, id: 'pi_pending', status: 'pending' }, { ...paid, id: 'pi_failed', status: 'failed' }],
    ),
    store: { store: async (content) => { stored.push(content); return 'a'.repeat(43) } },
    now: () => clock.now,
  })
  return { service, stored, clock }
}

const documentFor = ({ payment }: AttestedPayment) => ({
  schema: 'opidex-review/1' as const,
  entityId: payment.entityId,
  paymentKey: payment.paymentKey,
  title: 'Never arrived',
  body: 'The movers did not show up.',
})

test('attests a settled transaction to one reviewer', async () => {
  const { service } = setup()
  const { payment, signature } = await service.attestPayment({ transactionId: ' pi_1 ', entityId, reviewer })
  assert.equal(payment.paymentKey, paymentKeyFor('mock', 'pi_1'))
  assert.equal(payment.reviewer, reviewer)
  assert.equal(payment.amount, '128000')
  assert.equal(payment.proofType, ProofType.MockTransaction)
  assert.equal(Number(payment.expiresAt), START / 1000 + 900)
  assert.ok(!JSON.stringify(payment).includes('pi_1'))
  assert.ok(
    await verifyTypedData({
      address: signer.address,
      domain: attestationDomain(chainId, contract),
      types: attestationTypes,
      primaryType: 'Payment',
      message: paymentFromJson(payment),
      signature,
    }),
  )
})

test('refuses unknown, unsettled and mismatched transactions', async () => {
  const { service } = setup()
  const attest = (overrides: object) => service.attestPayment({ transactionId: 'pi_1', entityId, reviewer, ...overrides })
  await assert.rejects(attest({ transactionId: 'pi_missing' }), { code: 'TRANSACTION_NOT_FOUND' })
  await assert.rejects(attest({ transactionId: 'pi_pending' }), { code: 'TRANSACTION_NOT_SETTLED' })
  await assert.rejects(attest({ transactionId: 'pi_failed' }), { code: 'TRANSACTION_NOT_SETTLED' })
  await assert.rejects(attest({ entityId: entityIdFor('mock', 'acct_2') }), { code: 'ENTITY_MISMATCH' })
  await assert.rejects(attest({ reviewer: 'casey' }), { code: 'INVALID_REQUEST' })
  await assert.rejects(attest({ transactionId: '' }), { code: 'INVALID_REQUEST' })
  await assert.rejects(service.attestPayment(null), { code: 'INVALID_REQUEST' })
})

test('a payment to an email is attested only for the profile of that email account', async () => {
  const { merchantId: _, ...details } = paid
  const payeeEmail = 'Sam+jobs@example.com'
  const service = new AttestorService({
    signer, chainId, contract, emailId: hashEmail,
    source: new MockPaymentSource([], [{ ...details, payeeEmail }]),
    store: { store: async () => 'a'.repeat(43) },
  })
  const attest = (id: Hex) => service.attestPayment({ transactionId: 'pi_1', entityId: id, reviewer })
  const attested = await attest(hashEmail('sam@example.com'))
  assert.equal(attested.payment.entityId, hashEmail('sam@example.com'))
  assert.ok(!JSON.stringify(attested).toLowerCase().includes('sam'))
  await assert.rejects(attest(hashEmail('alex@example.com')), { code: 'ENTITY_MISMATCH' })
  await assert.rejects(attest(entityId), { code: 'ENTITY_MISMATCH' })
})

test('attests only known business names', async () => {
  const { service } = setup()
  assert.equal((await service.attestEntity({ entityId })).name, 'Northwind Movers')
  await assert.rejects(service.attestEntity({ entityId: entityIdFor('mock', 'acct_9') }), { code: 'ENTITY_NOT_FOUND' })
})

test('stores the exact encoded review for a valid attestation', async () => {
  const { service, stored } = setup()
  const attested = await service.attestPayment({ transactionId: 'pi_1', entityId, reviewer })
  const document = documentFor(attested)
  assert.deepEqual(await service.storeReview({ ...attested, document }), { arweaveTxId: 'a'.repeat(43) })
  assert.deepEqual(stored, [encodeReviewDocument(document)])
})

test('refuses to store text without a matching, current attestation', async () => {
  const { service, stored, clock } = setup()
  const attested = await service.attestPayment({ transactionId: 'pi_1', entityId, reviewer })
  const document = documentFor(attested)
  const altered = { ...attested, payment: { ...attested.payment, amount: '1' } }
  await assert.rejects(service.storeReview({ ...altered, document }), { code: 'INVALID_ATTESTATION' })
  const foreign = { ...document, paymentKey: paymentKeyFor('mock', 'pi_2') }
  await assert.rejects(service.storeReview({ ...attested, document: foreign }), { code: 'INVALID_REQUEST' })
  await assert.rejects(service.storeReview({ ...attested, document: { ...document, body: '' } }), { code: 'INVALID_REQUEST' })
  await assert.rejects(service.storeReview({ document }), { code: 'INVALID_REQUEST' })
  clock.now += 901_000
  await assert.rejects(service.storeReview({ ...attested, document }), { code: 'INVALID_ATTESTATION' })
  assert.equal(stored.length, 0)
})

test('malformed signatures and payment fields are refusals, not server errors', async () => {
  const { service, stored } = setup()
  const attested = await service.attestPayment({ transactionId: 'pi_1', entityId, reviewer })
  const document = documentFor(attested)
  const signatures = ['0x1234', `0x${'00'.repeat(65)}`, `${attested.signature.slice(0, -2)}05`]
  for (const signature of signatures) {
    await assert.rejects(service.storeReview({ ...attested, signature, document }), { code: 'INVALID_ATTESTATION' })
  }
  const changes = [{ currency: '0x55534455' }, { proofType: 999 }, { proofType: 1.5 }, { expiresAt: '9'.repeat(20) }]
  for (const change of changes) {
    const payment = { ...attested.payment, ...change }
    await assert.rejects(service.storeReview({ ...attested, payment, document }), { code: 'INVALID_ATTESTATION' })
  }
  assert.equal(stored.length, 0)
})

test('a source fault is never signed, and its error does not name the transaction', async () => {
  for (const fault of [{ paidAt: 'yesterday' }, { amount: 0 }, { amount: -5 }, { amount: 1.5 }]) {
    const service = new AttestorService({
      signer, chainId, contract, emailId: hashEmail,
      source: new MockPaymentSource([{ id: 'acct_1', name: 'A' }], [{ ...paid, id: 'pi_SECRET', ...fault }]),
      store: { store: async () => assert.fail('nothing should be stored') },
    })
    await assert.rejects(service.attestPayment({ transactionId: 'pi_SECRET', entityId, reviewer }), (error: Error) => {
      assert.match(error.message, /invalid date or amount/)
      assert.ok(!error.stack?.includes('pi_SECRET'))
      return true
    })
  }
})

test('fixtures must be consistent', () => {
  assert.throws(() => new MockPaymentSource([], [paid]), { message: /unknown merchant/ })
  const both = { ...paid, payeeEmail: 'sam@example.com' } as unknown as SourceTransaction
  const neither = { ...paid, merchantId: undefined } as unknown as SourceTransaction
  for (const transaction of [both, neither]) {
    assert.throws(() => new MockPaymentSource([{ id: 'acct_1', name: 'A' }], [transaction]), { message: /either a merchant/ })
  }
  const noPayer = { ...paid, payerEmail: 'alex' }
  assert.throws(() => new MockPaymentSource([{ id: 'acct_1', name: 'A' }], [noPayer]), { message: /valid email/ })
  assert.throws(() => new MockPaymentSource([{ id: 'acct_1', name: 'A' }], [paid, paid]), { message: /Duplicate/ })
})

test('HTTP maps failures to status codes', async (t) => {
  const { service } = setup()
  const deployment = { chainId, contract, rpcUrl: 'http://rpc', arweaveUrl: 'http://ar', signingKeys: [] }
  const server = createAttestorServer(service, setupEmails().emails, setupReports().reports, deployment).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const post = async (path: string, body: string, type = 'application/json') => {
    const response = await fetch(url + path, { method: 'POST', headers: { 'content-type': type }, body })
    return { status: response.status, body: (await response.json()) as { error?: { code: string } } }
  }

  assert.deepEqual(await (await fetch(`${url}/v1/config`)).json(), deployment)
  assert.equal((await fetch(`${url}/v1/payments/attest`)).status, 405)
  assert.equal((await post('/constructor', '{}')).status, 404)
  assert.equal((await post('/v1/payments/attest', '{}', 'text/plain')).status, 415)
  assert.equal((await post('/v1/payments/attest', '{')).body.error?.code, 'INVALID_REQUEST')
  assert.equal((await post('/v1/payments/attest', `"${'x'.repeat(70_000)}"`)).status, 422)
  const missing = await post('/v1/payments/attest', JSON.stringify({ transactionId: 'nope', entityId, reviewer }))
  assert.deepEqual([missing.status, missing.body.error?.code], [404, 'TRANSACTION_NOT_FOUND'])
})

const COMMITMENT: Hex = `0x${'c0'.repeat(32)}`
const claimRequest = {
  claim: {
    emailId: hashEmail('alex@example.com'), commitment: COMMITMENT, claimNumber: '1', anchorBlock: '0',
    blindedEmail: `0x00${'b1'.repeat(31)}` as Hex,
  },
  signature: '0x1234',
  proof: '0x5678',
}

function setupEmails(emailId = hashEmail) {
  const relayed: { claim?: EmailClaim; opened?: Hex; released?: Hex; signature?: Hex; proof?: Hex }[] = []
  const relay: EmailProfileRelay = {
    open: async (opened, signature) => { relayed.push({ opened, signature }) },
    claim: async (claim, signature, proof) => { relayed.push({ claim, signature, proof }) },
    release: async (released) => { relayed.push({ released }) },
  }
  const emails = new EmailProfileService({ signer, chainId, contract, emailId, relay })
  return { emails, relayed }
}

test('an email ID is stable across spellings, and depends on the secret key', async () => {
  const { emails } = setupEmails()
  const { emailId } = await emails.lookUp({ email: 'alex@example.com' })
  assert.deepEqual(await emails.lookUp({ email: ' Alex+shop@Example.com' }), { emailId })
  assert.notEqual((await emails.lookUp({ email: 'alexa@example.com' })).emailId, emailId)
  const otherKey = setupEmails(createEmailHasher(new Uint8Array(32).fill(8))).emails
  assert.notEqual((await otherKey.lookUp({ email: 'alex@example.com' })).emailId, emailId)
  assert.throws(() => createEmailHasher(new Uint8Array(16)), { message: /32 bytes/ })
})

test('opening a profile needs no proof of control and relays only the hashed ID', async () => {
  const { emails, relayed } = setupEmails()
  const { emailId } = await emails.open({ email: 'stranger@example.com' })
  assert.equal(relayed[0]?.opened, emailId)
  assert.ok(!JSON.stringify(relayed).includes('stranger'))
  await assert.rejects(emails.open({ email: 'stranger' }), { code: 'INVALID_REQUEST' })
  await assert.rejects(emails.open({}), { code: 'INVALID_REQUEST' })
})

test('a binding connects an email ID to a fresh blinded email, and says nothing about the claimant', async () => {
  const { emails, relayed } = setupEmails()
  const first = await emails.bind({ email: 'Alex+shop@example.com' })
  assert.equal(first.email, 'alex@example.com')
  assert.equal(first.emailId, hashEmail('alex@example.com'))
  assert.equal(first.blindedEmail, blindEmail('alex@example.com', first.blinding))
  assert.notEqual((await emails.bind({ email: 'alex@example.com' })).blindedEmail, first.blindedEmail)
  assert.ok(
    await verifyTypedData({
      address: signer.address, domain: attestationDomain(chainId, contract), types: attestationTypes,
      primaryType: 'EmailBinding', message: first, signature: first.signature,
    }),
  )
  await assert.rejects(emails.bind({ email: 'alex' }), { code: 'INVALID_REQUEST' })
  assert.equal(relayed.length, 0)
})

test('a claim is relayed unchanged, and only when it is well formed', async () => {
  const { emails, relayed } = setupEmails()
  const { claim } = claimRequest
  const malformed = [
    { claim: { ...claim, commitment: '0x12' } }, { claim: { ...claim, claimNumber: 1 } }, { claim: { ...claim, claimNumber: '-1' } },
    { claim: { ...claim, anchorBlock: '9'.repeat(30) } }, { claim: { ...claim, blindedEmail: undefined } }, { claim: null },
    { signature: 'x' }, { proof: '0x123' }, { proof: undefined },
  ]
  for (const change of malformed) {
    await assert.rejects(emails.claim({ ...claimRequest, ...change }), { code: 'INVALID_REQUEST' })
  }
  assert.equal(relayed.length, 0)
  assert.deepEqual(await emails.claim(claimRequest), { emailId: claim.emailId })
  assert.deepEqual(relayed, [
    { claim: { ...claim, claimNumber: 1n, anchorBlock: 0n }, signature: claimRequest.signature, proof: claimRequest.proof },
  ])
})

const ENVIRONMENT = environmentSalt('test')

function setupReports(transactions: SourceTransaction[] = [paid, { ...paid, id: 'pi_pending', status: 'pending' }]) {
  const relayed: { report: SealedReport; signature: Hex }[] = []
  const reports = new ReportService({
    signer, environment: ENVIRONMENT, emailId: hashEmail, reportKey: new Uint8Array(32).fill(9),
    source: new MockPaymentSource([{ id: 'acct_1', name: 'Northwind Movers' }, { id: 'acct_2', name: 'Brightline' }], transactions),
    relay: { report: async (report, signature) => { relayed.push({ report, signature }) } },
  })
  return { reports, relayed }
}

test('both sides of a payment give the same signed report, which either can open', async () => {
  const { reports, relayed } = setupReports()
  const fromPayer = await reports.report({ transactionId: ' pi_1 ', email: 'Alex+shop@example.com' })
  assert.deepEqual(await reports.report({ transactionId: 'pi_1', merchantId: 'acct_1' }), fromPayer)
  assert.deepEqual(relayed[0], relayed[1])

  const { report, signature } = relayed[0]!
  const expected = {
    paymentKey: paymentKeyFor('mock', 'pi_1'), payerId: hashEmail('alex@example.com'), payeeId: entityId,
    amount: 128000n, currency: '0x555344', paidAt: BigInt(Date.parse(paid.paidAt) / 1000), proofType: ProofType.MockTransaction,
  }
  assert.deepEqual(await openReport(report, 'pi_1', { email: 'alex@example.com' }), { ...expected, role: 'payer' })
  assert.deepEqual(await openReport(report, 'pi_1', { merchantId: 'acct_1' }), { ...expected, role: 'payee' })
  assert.ok(
    await verifyTypedData({
      address: signer.address, domain: recordDomain(ENVIRONMENT), types: reportTypes,
      primaryType: 'TransactionReport', message: report, signature,
    }),
  )
})

test('only the two sides can report a payment, and outsiders learn nothing by trying', async () => {
  const { reports, relayed } = setupReports()
  const unknown = { code: 'TRANSACTION_NOT_FOUND', message: 'No payment matches this transaction ID' }
  await assert.rejects(reports.report({ transactionId: 'pi_missing', email: 'alex@example.com' }), unknown)
  await assert.rejects(reports.report({ transactionId: 'pi_1', email: 'sam@example.com' }), unknown)
  await assert.rejects(reports.report({ transactionId: 'pi_1', merchantId: 'acct_2' }), unknown)
  await assert.rejects(reports.report({ transactionId: 'pi_pending', email: 'sam@example.com' }), unknown)
  await assert.rejects(reports.report({ transactionId: 'pi_pending', email: 'alex@example.com' }), { code: 'TRANSACTION_NOT_SETTLED' })
  const malformed = [
    {}, { email: 'alex' }, { merchantId: '' }, { merchantId: 7 }, { email: 'alex@example.com', merchantId: 'acct_1' },
    { email: 'alex@example.com', transactionId: ' ' },
  ]
  for (const change of malformed) {
    await assert.rejects(reports.report({ transactionId: 'pi_1', ...change }), { code: 'INVALID_REQUEST' })
  }
  assert.equal(relayed.length, 0)
})

test('a payment to oneself is not reported, and a corrected payment gets its own report', async () => {
  const { merchantId: _, ...details } = paid
  const self = setupReports([{ ...details, payeeEmail: 'Alex+shop@example.com' }])
  await assert.rejects(self.reports.report({ transactionId: 'pi_1', email: 'alex@example.com' }), { code: 'SELF_PAYMENT' })
  assert.equal(self.relayed.length, 0)

  const first = await setupReports().reports.report({ transactionId: 'pi_1', merchantId: 'acct_1' })
  const corrected = setupReports([{ ...paid, amount: 120000 }]).reports
  assert.notDeepEqual(await corrected.report({ transactionId: 'pi_1', merchantId: 'acct_1' }), first)
})
