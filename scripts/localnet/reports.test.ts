import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { entityIdFor, opidexAbi, ProofType } from '@opidex/protocol'
import { createPublicClient, http } from 'viem'
import { freePort, startLocalnet, type Localnet } from './stack.ts'

let localnet: Localnet
let directory: string

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'opidex-reports-'))
  localnet = await startLocalnet({
    rpcPort: 0, arweavePort: await freePort(), attestorPort: 0, mailPort: 0, arweaveDirectory: join(directory, 'arweave'),
  })
})
after(async () => {
  await localnet?.stop()
  await rm(directory, { recursive: true, force: true })
})

test('a customer reports a payment, the business reports it too, and it counts once', async () => {
  const { client } = localnet
  const transactionId = 'pi_mock_northwind_001'
  const customer = { transactionId, party: { email: 'alex@example.com' } }
  const business = { transactionId, party: { merchantId: 'acct_mock_northwind' } }
  assert.equal(await client.findReport(business), null)

  const reported = await client.reportTransaction(customer)
  const { emailId } = await client.lookUpEmail('alex@example.com')
  assert.equal(reported.role, 'payer')
  assert.equal(reported.payerId, emailId)
  assert.equal(reported.payeeId, entityIdFor('mock', 'acct_mock_northwind'))
  assert.deepEqual([reported.amount, reported.currency, reported.proofType], [128000n, 'USD', ProofType.MockTransaction])
  assert.equal(reported.paidAt, Date.parse('2026-11-14T16:20:00Z') / 1000)
  assert.equal(new Date(reported.deadline * 1000).toISOString(), '2027-01-14T00:00:00.000Z')

  // The business finds the customer's report with its own evidence, before it reports anything.
  assert.deepEqual(await client.findReport(business), { ...reported, role: 'payee' })
  assert.deepEqual(await client.reportTransaction(business), { ...reported, role: 'payee' })
  assert.deepEqual(await client.listReports(), [{ id: reported.id, deadline: reported.deadline, mocked: true }])
})

test('two people who never joined can report at the same moment, and outsiders learn nothing', async () => {
  const { client, deployment } = localnet
  const transactionId = 'pi_mock_sam_001'
  const before = (await client.listReports()).length
  const [payer, payee] = await Promise.all([
    client.reportTransaction({ transactionId, party: { email: 'alex@example.com' } }),
    client.reportTransaction({ transactionId, party: { email: 'sam@example.com' } }),
  ])
  assert.deepEqual([payer.role, payee.role, payer.id], ['payer', 'payee', payee.id])
  assert.equal((await client.listReports()).length, before + 1)
  // A report creates no profile, because that would show that someone was named in a payment.
  assert.equal(await client.getEmailProfile(payer.payerId), null)
  assert.equal(await client.getEmailProfile(payer.payeeId), null)

  const stranger = { transactionId, party: { email: 'casey@example.com' } }
  assert.equal(await client.findReport(stranger), null)
  await assert.rejects(client.reportTransaction(stranger), { code: 'TRANSACTION_NOT_FOUND' })

  // Everything public about the report: the event, and the transaction that carried it.
  const chain = createPublicClient({ transport: http(deployment.rpcUrl) })
  const events = await chain.getContractEvents({
    address: deployment.contract, abi: opidexAbi, eventName: 'TransactionReported', args: { reportId: payer.id }, fromBlock: 0n,
  })
  const sent = await chain.getTransaction({ hash: events[0]!.transactionHash })
  const visible = JSON.stringify([events, sent], (_, value) => (typeof value === 'bigint' ? String(value) : value)).toLowerCase()
  const hidden = [transactionId, 'alex@example.com', 'sam@example.com'].map((text) => Buffer.from(text).toString('hex'))
  for (const secret of [...hidden, payer.payerId.slice(2), payer.payeeId.slice(2), payer.paymentKey.slice(2)]) {
    assert.ok(!visible.includes(secret))
  }
})

test('a payment that is not completed cannot be reported', async () => {
  const pending = { transactionId: 'pi_mock_northwind_pending', party: { email: 'alex@example.com' } }
  await assert.rejects(localnet.client.reportTransaction(pending), { code: 'TRANSACTION_NOT_SETTLED' })
})

test('a payment that was corrected and reported again is found in its newest form', async () => {
  const { client, transactions } = localnet
  const input = { transactionId: 'pi_mock_brightline_001', party: { email: 'alex@example.com' } }
  const first = await client.reportTransaction(input)
  transactions.find(({ id }) => id === input.transactionId)!.amount = 800000
  const corrected = await client.reportTransaction(input)
  assert.notEqual(corrected.id, first.id)
  assert.equal(corrected.amount, 800000n)
  assert.deepEqual(await client.findReport(input), corrected)
})
