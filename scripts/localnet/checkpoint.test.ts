import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { entityIdFor, ProofType } from '@opidex/protocol'
import type { Address } from 'viem'
import { freePort, startLocalnet, type Localnet } from './stack.ts'

let localnet: Localnet
let directory: string
let casey: Address
let jordan: Address
const northwind = entityIdFor('mock', 'acct_mock_northwind')
const voltcart = entityIdFor('mock', 'acct_mock_voltcart')
const complaint = { title: 'Never arrived', body: 'Paid the deposit. The crew did not show up — no refund offered.' }

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'opidex-localnet-'))
  localnet = await startLocalnet({
    rpcPort: 0, arweavePort: await freePort(), attestorPort: 0, arweaveDirectory: join(directory, 'arweave'),
  })
  const accounts = await localnet.client.localAccounts()
  casey = accounts[1]!
  jordan = accounts[2]!
})
after(async () => {
  await localnet?.stop()
  await rm(directory, { recursive: true, force: true })
})

test('checkpoint: a registered account reviews an entity with a mocked transaction ID', async () => {
  const { client, deployment } = localnet
  const submission = { account: casey, entityId: northwind, transactionId: 'pi_mock_northwind_001', ...complaint }
  await assert.rejects(client.submitReview(submission), { message: 'Register an account before submitting a review' })

  await client.registerAccount(casey, 'casey')
  const { arweaveTxId } = await client.submitReview(submission)

  const [review, ...rest] = await client.listReviews(northwind)
  assert.equal(rest.length, 0)
  assert.ok(review)
  assert.equal(review.handle, 'casey')
  assert.equal(review.amount, 128000n)
  assert.equal(review.currency, 'USD')
  assert.equal(review.proofType, ProofType.MockTransaction)
  assert.equal(review.document?.title, complaint.title)
  assert.equal(review.document?.body, complaint.body)
  assert.equal((await client.getEntity(northwind))?.reviewCount, 1)

  const stored = await (await fetch(`${deployment.arweaveUrl}/${arweaveTxId}`)).text()
  assert.ok(stored.includes(complaint.title))
  assert.ok(!stored.includes('pi_mock_northwind_001'), 'the raw transaction ID must stay private')
})

test('the same transaction cannot back a second review from another account', async () => {
  const { client } = localnet
  await client.registerAccount(jordan, 'jordan')
  await assert.rejects(
    client.submitReview({ account: jordan, entityId: northwind, transactionId: 'pi_mock_northwind_001', ...complaint }),
    { message: 'This transaction already has a review' },
  )
})

test('unknown, pending and mismatched transactions are refused', async () => {
  const submit = (transactionId: string, entityId = northwind) =>
    localnet.client.submitReview({ account: jordan, entityId, transactionId, ...complaint })
  await assert.rejects(submit('pi_invented'), { code: 'TRANSACTION_NOT_FOUND' })
  await assert.rejects(submit('pi_mock_northwind_pending'), { code: 'TRANSACTION_NOT_SETTLED' })
  await assert.rejects(submit('pi_mock_voltcart_001'), { code: 'ENTITY_MISMATCH' })
})

test('the first review of a business opens its profile', async () => {
  const { client } = localnet
  assert.equal(await client.getEntity(voltcart), null)
  await client.submitReview({ account: jordan, entityId: voltcart, transactionId: 'pi_mock_voltcart_001', ...complaint })
  const entity = await client.getEntity(voltcart)
  assert.deepEqual([entity?.name, entity?.reviewCount], ['VoltCart Electronics', 1])
  assert.equal((await client.listEntities()).length, 3)
})
