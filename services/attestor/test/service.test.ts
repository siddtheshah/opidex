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
  paymentKeyFor,
  ProofType,
  recordDomain,
  reportTypes,
  ticketFromJson,
  ticketTypes,
  type SealedReport,
  type SignedTicket,
  type VolumeStatement,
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
  VolumeService,
  type EmailProfileRelay,
  type SourceTransaction,
} from '../src/index.ts'

const signer = privateKeyToAccount(generatePrivateKey())
const contract: Address = `0x${'11'.repeat(20)}`
const chainId = 31337
const entityId = entityIdFor('mock', 'acct_1')
const hashEmail = createEmailHasher(new Uint8Array(32).fill(7))
const ENVIRONMENT = environmentSalt('test')
const alex = { transactionId: 'pi_1', email: 'alex@example.com', entityId }

const paid = {
  id: 'pi_1', payerEmail: 'alex@example.com', merchantId: 'acct_1', amount: 128000, currency: 'USD', paidAt: '2026-11-14T16:20:00Z', status: 'succeeded',
} satisfies SourceTransaction

const merchants = [{ id: 'acct_1', name: 'Northwind Movers' }, { id: 'acct_2', name: 'Brightline' }]

function setup(transactions: SourceTransaction[] = [paid, { ...paid, id: 'pi_pending', status: 'pending' }, { ...paid, id: 'pi_failed', status: 'failed' }]) {
  const stored: Uint8Array[] = []
  const service = new AttestorService({
    signer, chainId, contract, environment: ENVIRONMENT, reports: setupReports(transactions).reports,
    source: new MockPaymentSource(merchants, transactions),
    store: { store: async (content) => { stored.push(content); return 'a'.repeat(43) } },
  })
  return { service, stored }
}

const documentFor = ({ ticket }: SignedTicket) => ({
  schema: 'opidex-review/2' as const,
  entityId: ticket.payeeId,
  ticketId: ticket.id,
  title: 'Never arrived',
  body: 'The movers did not show up.',
})

test('signs a ticket that names the report and the email that paid, without exact details', async () => {
  const { service } = setup()
  const { ticket, signature } = await service.signTicket({ ...alex, transactionId: ' pi_1 ', email: 'Alex+shop@example.com' })
  const { reportId } = await setupReports().reports.currentReport(alex)
  assert.deepEqual(ticket, {
    id: ticket.id, reportId, payerId: hashEmail('alex@example.com'), payeeId: entityId,
    amount: '100000', currency: '0x555344', proofType: ProofType.MockTransaction,
  })
  // Anyone with a transaction ID can work out the payment key, so it must not appear.
  assert.ok(!JSON.stringify(ticket).includes(paymentKeyFor('mock', 'pi_1').slice(2)))
  assert.ok(
    await verifyTypedData({
      address: signer.address,
      domain: recordDomain(ENVIRONMENT),
      types: ticketTypes,
      primaryType: 'ReviewTicket',
      message: ticketFromJson(ticket),
      signature,
    }),
  )
})

test('a corrected payment keeps its ticket ID, and another payment gets its own', async () => {
  const { ticket } = await setup().service.signTicket(alex)
  const corrected = (await setup([{ ...paid, amount: 120000 }]).service.signTicket(alex)).ticket
  assert.equal(corrected.id, ticket.id)
  assert.notEqual(corrected.reportId, ticket.reportId)
  const second = setup([paid, { ...paid, id: 'pi_2' }]).service
  assert.notEqual((await second.signTicket({ ...alex, transactionId: 'pi_2' })).ticket.id, ticket.id)
})

test('refuses a ticket for unknown, unsettled and mismatched transactions, and for everyone but the payer', async () => {
  const { service } = setup()
  const sign = (overrides: object) => service.signTicket({ ...alex, ...overrides })
  const unknown = { code: 'TRANSACTION_NOT_FOUND', message: 'No payment matches this transaction ID' }
  await assert.rejects(sign({ transactionId: 'pi_missing' }), unknown)
  await assert.rejects(sign({ email: 'sam@example.com' }), unknown)
  await assert.rejects(sign({ transactionId: 'pi_pending' }), { code: 'TRANSACTION_NOT_SETTLED' })
  await assert.rejects(sign({ transactionId: 'pi_failed' }), { code: 'TRANSACTION_NOT_SETTLED' })
  await assert.rejects(sign({ entityId: entityIdFor('mock', 'acct_2') }), { code: 'ENTITY_MISMATCH' })
  await assert.rejects(sign({ email: undefined, merchantId: 'acct_1' }), { code: 'NOT_THE_PAYER' })
  await assert.rejects(sign({ email: undefined }), { code: 'INVALID_REQUEST' })
  await assert.rejects(sign({ entityId: 'acct_1' }), { code: 'INVALID_REQUEST' })
  await assert.rejects(sign({ transactionId: '' }), { code: 'INVALID_REQUEST' })
  await assert.rejects(service.signTicket(null), { code: 'INVALID_REQUEST' })
})

test('a ticket for a payment to an email names only the profile of that email account', async () => {
  const { merchantId: _, ...details } = paid
  const { service } = setup([{ ...details, payeeEmail: 'Sam+jobs@example.com' }])
  const signed = await service.signTicket({ ...alex, entityId: hashEmail('sam@example.com') })
  assert.equal(signed.ticket.payeeId, hashEmail('sam@example.com'))
  assert.ok(!JSON.stringify(signed).toLowerCase().includes('sam'))
  await assert.rejects(service.signTicket(alex), { code: 'ENTITY_MISMATCH' })
  await assert.rejects(service.signTicket({ ...alex, email: 'sam@example.com' }), { code: 'NOT_THE_PAYER' })
})

test('attests only known business names', async () => {
  const { service } = setup()
  assert.equal((await service.attestEntity({ entityId })).name, 'Northwind Movers')
  await assert.rejects(service.attestEntity({ entityId: entityIdFor('mock', 'acct_9') }), { code: 'ENTITY_NOT_FOUND' })
})

test('stores the exact encoded review for a valid ticket', async () => {
  const { service, stored } = setup()
  const signed = await service.signTicket(alex)
  const document = documentFor(signed)
  assert.deepEqual(await service.storeReview({ ...signed, document }), { arweaveTxId: 'a'.repeat(43) })
  assert.deepEqual(stored, [encodeReviewDocument(document)])
})

test('refuses to store text without a matching ticket', async () => {
  const { service, stored } = setup()
  const signed = await service.signTicket(alex)
  const document = documentFor(signed)
  const altered = { ...signed, ticket: { ...signed.ticket, amount: '1' } }
  await assert.rejects(service.storeReview({ ...altered, document }), { code: 'INVALID_ATTESTATION' })
  const foreign = { ...document, ticketId: paymentKeyFor('mock', 'pi_2') }
  await assert.rejects(service.storeReview({ ...signed, document: foreign }), { code: 'INVALID_REQUEST' })
  await assert.rejects(service.storeReview({ ...signed, document: { ...document, body: '' } }), { code: 'INVALID_REQUEST' })
  await assert.rejects(service.storeReview({ document }), { code: 'INVALID_REQUEST' })
  assert.equal(stored.length, 0)
})

test('malformed signatures and ticket fields are refusals, not server errors', async () => {
  const { service, stored } = setup()
  const signed = await service.signTicket(alex)
  const document = documentFor(signed)
  const signatures = ['0x1234', `0x${'00'.repeat(65)}`, `${signed.signature.slice(0, -2)}05`]
  for (const signature of signatures) {
    await assert.rejects(service.storeReview({ ...signed, signature, document }), { code: 'INVALID_ATTESTATION' })
  }
  const changes = [{ currency: '0x55534455' }, { proofType: 999 }, { proofType: 1.5 }, { amount: '9'.repeat(39) }]
  for (const change of changes) {
    const ticket = { ...signed.ticket, ...change }
    await assert.rejects(service.storeReview({ ...signed, ticket, document }), { code: 'INVALID_ATTESTATION' })
  }
  for (const change of [{ amount: 1 }, { amount: '-1' }, { id: '0x12' }, { currency: 'USD' }]) {
    const ticket = { ...signed.ticket, ...change }
    await assert.rejects(service.storeReview({ ...signed, ticket, document }), { code: 'INVALID_REQUEST' })
  }
  assert.equal(stored.length, 0)
})

test('a source fault is never signed, and its error does not name the transaction', async () => {
  for (const fault of [{ paidAt: 'yesterday' }, { amount: 0 }, { amount: -5 }, { amount: 1.5 }]) {
    const { service } = setup([{ ...paid, id: 'pi_SECRET', ...fault }])
    await assert.rejects(service.signTicket({ ...alex, transactionId: 'pi_SECRET' }), (error: Error) => {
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
  const server = createAttestorServer(service, setupEmails().emails, setupReports().reports, setupVolume().volume, deployment).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const post = async (path: string, body: string, type = 'application/json') => {
    const response = await fetch(url + path, { method: 'POST', headers: { 'content-type': type }, body })
    return { status: response.status, body: (await response.json()) as { error?: { code: string } } }
  }

  assert.deepEqual(await (await fetch(`${url}/v1/config`)).json(), deployment)
  assert.equal((await fetch(`${url}/v1/reviews/ticket`)).status, 405)
  assert.equal((await post('/constructor', '{}')).status, 404)
  assert.equal((await post('/v1/reviews/ticket', '{}', 'text/plain')).status, 415)
  assert.equal((await post('/v1/reviews/ticket', '{')).body.error?.code, 'INVALID_REQUEST')
  assert.equal((await post('/v1/reviews/ticket', `"${'x'.repeat(70_000)}"`)).status, 422)
  const missing = await post('/v1/reviews/ticket', JSON.stringify({ ...alex, transactionId: 'nope' }))
  assert.deepEqual([missing.status, missing.body.error?.code], [404, 'TRANSACTION_NOT_FOUND'])
})

function setupEmails(emailId = hashEmail) {
  const relayed: { opened: Hex; signature: Hex }[] = []
  const relay: EmailProfileRelay = {
    open: async (opened, signature) => { relayed.push({ opened, signature }) },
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

function setupReports(transactions: SourceTransaction[] = [paid, { ...paid, id: 'pi_pending', status: 'pending' }]) {
  const relayed: { report: SealedReport; signature: Hex }[] = []
  const reports = new ReportService({
    signer, environment: ENVIRONMENT, emailId: hashEmail, reportKey: new Uint8Array(32).fill(9),
    source: new MockPaymentSource(merchants, transactions),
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

function setupVolume(transactions: SourceTransaction[] = [paid]) {
  const { reports, relayed } = setupReports(transactions)
  const volume = new VolumeService({ signer, chainId, contract, reports, weiPerUnit: { USD: 10n, EUR: 11n } })
  return { volume, relayed }
}

test('signs one total of rounded sales for each currency, and reports each sale once', async () => {
  const { merchantId: _, ...details } = paid
  const sale = (id: string, amount: number, currency = 'USD'): SourceTransaction =>
    ({ ...details, id, amount, currency, payeeEmail: 'sam@example.com' })
  const own: SourceTransaction = { ...details, id: 'pi_own', payerEmail: 'sam@example.com', payeeEmail: 'alex@example.com' }
  const { volume, relayed } = setupVolume([sale('pi_1', 128000), sale('pi_2', 940), sale('pi_3', 7700, 'EUR'), sale('pi_4', 100, 'JPY'), own])
  const attest = (...transactionIds: unknown[]) => volume.attest({ email: 'Sam+jobs@example.com', transactionIds })
  await assert.rejects(attest('pi_1', 'pi_own'), { code: 'NOT_THE_PAYEE' })
  await assert.rejects(attest('pi_1', 'pi_4'), { code: 'CURRENCY_NOT_SUPPORTED' })
  await assert.rejects(attest('pi_1', 'pi_unknown'), { code: 'TRANSACTION_NOT_FOUND' })
  await assert.rejects(attest(), { code: 'INVALID_REQUEST' })
  await assert.rejects(attest(...Array(501).fill('pi_1')), { code: 'INVALID_REQUEST' })
  assert.equal(relayed.length, 0, 'a refused request reports nothing')

  const signed = await attest('pi_1', ' pi_1 ', 'pi_2', 'pi_3')
  assert.equal(relayed.length, 3)
  assert.deepEqual(signed.map(({ currency, amount, weiPerUnit }) => [currency, amount, weiPerUnit]), [
    ['0x555344', '100900', '10'], ['0x455552', '8000', '11'],
  ])
  const { signature, ...json } = signed[0]!
  assert.equal(json.emailId, hashEmail('sam@example.com'))
  const message: VolumeStatement = {
    ...json, amount: BigInt(json.amount), weiPerUnit: BigInt(json.weiPerUnit), expiresAt: BigInt(json.expiresAt),
  }
  const lifetime = Number(message.expiresAt) - Date.now() / 1000
  assert.ok(lifetime > 3500 && lifetime <= 3600)
  assert.ok(await verifyTypedData({
    address: signer.address, domain: attestationDomain(chainId, contract), types: attestationTypes,
    primaryType: 'VolumeStatement', message, signature,
  }))
})

test('the volume service does not start with a currency that has no score', () => {
  const { reports } = setupReports()
  assert.throws(() => new VolumeService({ signer, chainId, contract, reports, weiPerUnit: { JPY: 1n } }), {
    message: 'The score has no unit for sales in JPY',
  })
})
