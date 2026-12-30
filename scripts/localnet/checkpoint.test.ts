import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { EmailProofType, entityIdFor, OpidexClient, opidexAbi, ProofType } from '@opidex/protocol'
import { createPublicClient, http, type Address } from 'viem'
import { startArlocal } from './processes.ts'
import { freePort, startLocalnet, type Localnet } from './stack.ts'

let localnet: Localnet
let directory: string
let casey: Address
let jordan: Address
let taylor: Address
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
  taylor = accounts[3]!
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

test('two simultaneous first reviews of a business both succeed and open one profile', async () => {
  const { client } = localnet
  assert.equal(await client.getEntity(voltcart), null)
  await Promise.all([
    client.submitReview({ account: jordan, entityId: voltcart, transactionId: 'pi_mock_voltcart_001', ...complaint }),
    client.submitReview({ account: casey, entityId: voltcart, transactionId: 'pi_mock_voltcart_002', ...complaint }),
  ])
  const entity = await client.getEntity(voltcart)
  assert.deepEqual([entity?.name, entity?.reviewCount], ['VoltCart Electronics', 2])
  assert.equal((await client.listEntities()).length, 3)
})

test('altered or stalled text is flagged without hiding other reviews', async (t) => {
  const { client, deployment, attestorUrl } = localnet
  await client.submitReview({ account: casey, entityId: northwind, transactionId: 'pi_mock_northwind_002', ...complaint })
  const [first, second] = await client.listReviews(northwind)
  assert.ok(first?.document && second?.document)

  const altered = JSON.stringify({ ...first.document, body: 'Great service!' })
  const gateway = createServer((request, response) => {
    if (request.url === `/${first.arweaveTxId}`) response.end(altered)
  }).listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  t.after(() => { gateway.closeAllConnections(); gateway.close() })
  const arweaveUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`
  const [tampered, stalled] = await new OpidexClient({ ...deployment, arweaveUrl }, attestorUrl, 300).listReviews(northwind)
  assert.equal(tampered?.document, null)
  assert.equal(tampered?.documentError, 'Stored text does not match its on-chain hash')
  assert.equal(stalled?.document, null)
  assert.match(stalled?.documentError ?? '', /timeout/)
})

test('two accounts racing with one payment publish one review, and the loser learns why', async () => {
  const { client } = localnet
  const brightline = entityIdFor('mock', 'acct_mock_brightline')
  await client.registerAccount(taylor, 'taylor')
  const results = await Promise.allSettled(
    [jordan, taylor].map((account) =>
      client.submitReview({ account, entityId: brightline, transactionId: 'pi_mock_brightline_001', ...complaint }),
    ),
  )
  const failures = results.filter((result) => result.status === 'rejected')
  assert.equal(failures.length, 1)
  assert.match(String(failures[0]?.reason), /PaymentAlreadyReviewed|already has a review/)
  assert.equal((await client.listReviews(brightline)).length, 1)
})

test('a stranger creates an email profile, and only the mailbox owner can claim it', async () => {
  const { client } = localnet
  const alex = 'alex@example.com'
  assert.equal((await client.lookUpEmail(alex)).profile, null)
  const created = await client.createEmailProfile(alex)
  assert.equal(created.claim, null)
  assert.equal((await client.createEmailProfile('Alex+shop@example.com')).id, created.id)
  assert.equal((await client.getEntity(created.id))?.name, '')

  await assert.rejects(client.claimEmail(jordan, alex, 'guess'), { code: 'EMAIL_NOT_VERIFIED' })
  const claimed = await client.claimEmail(casey, alex, 'mock-alex')
  assert.equal(claimed.id, created.id)
  assert.equal(claimed.claim?.proofType, EmailProofType.MockMailbox)
  assert.equal(claimed.claim?.publicOwner, null)
  await assert.rejects(client.releaseEmail(jordan, created.id), { code: 'WRONG_EMAIL_OWNER' })
})

test('one account holds several emails, found again from its wallet alone', async () => {
  const { client, deployment, attestorUrl } = localnet
  // This address has no profile yet, so claiming it creates one.
  const work = await client.claimEmail(casey, 'alex@work.example', 'mock-alex-work')
  const { emailId: home } = await client.lookUpEmail('alex@example.com')
  const freshDevice = new OpidexClient(deployment, attestorUrl)
  assert.deepEqual((await freshDevice.listClaimedEmails(casey)).map(({ id }) => id), [home, work.id])
  assert.deepEqual(await freshDevice.listClaimedEmails(jordan), [])

  await client.publishEmailLink(casey, work.id)
  assert.equal((await client.getEmailProfile(work.id))?.claim?.publicOwner?.handle, 'casey')
  assert.equal((await client.getEmailProfile(home))?.claim?.publicOwner, null)
})

test('the mailbox decides: a new proof moves an email to another account', async () => {
  const { client } = localnet
  const { emailId } = await client.lookUpEmail('alex@example.com')
  await client.claimEmail(jordan, 'alex@example.com', 'mock-alex')
  assert.deepEqual((await client.listClaimedEmails(jordan)).map(({ id }) => id), [emailId])
  await assert.rejects(client.releaseEmail(casey, emailId), { code: 'WRONG_EMAIL_OWNER' })
  await client.releaseEmail(jordan, emailId)
  assert.equal((await client.getEmailProfile(emailId))?.claim, null)
  await assert.rejects(client.releaseEmail(jordan, emailId), { code: 'EMAIL_NOT_CLAIMED' })
})

test('simultaneous claims of one email leave one owner, and the loser learns why', async () => {
  const { client } = localnet
  const results = await Promise.allSettled(
    [casey, taylor].map((account) => client.claimEmail(account, 'hello@northwind.example', 'mock-northwind')),
  )
  const failures = results.filter((result) => result.status === 'rejected')
  // They can also run one after the other, in which case the second replaces the first.
  for (const { reason } of failures) assert.match(String(reason), /claimed in the meantime|did not record this claim/)
  const owners = await Promise.all([casey, taylor].map((account) => client.listClaimedEmails(account)))
  const { emailId } = await client.lookUpEmail('hello@northwind.example')
  assert.equal(owners.flat().filter(({ id }) => id === emailId).length, 1)
})

test('simultaneous requests for different emails all succeed', async () => {
  const { client } = localnet
  const created = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => client.createEmailProfile(`person${n}@example.com`)))
  assert.equal(new Set(created.map(({ id }) => id)).size, 6)
  const claimed = await Promise.all([
    client.claimEmail(casey, 'alex@example.com', 'mock-alex'),
    client.claimEmail(jordan, 'alex@work.example', 'mock-alex-work'),
    client.claimEmail(taylor, 'hello@northwind.example', 'mock-northwind'),
  ])
  assert.ok(claimed.every(({ claim }) => claim))
  // A refused request must not block the ones after it.
  const [refused, opened] = await Promise.allSettled([
    client.releaseEmail(jordan, claimed[0]!.id), client.createEmailProfile('person7@example.com'),
  ])
  assert.deepEqual([refused.status, opened.status], ['rejected', 'fulfilled'])
})

test('relay transactions show neither the people nor the addresses involved', async () => {
  const { deployment } = localnet
  const chain = createPublicClient({ transport: http(deployment.rpcUrl) })
  const claims = await chain.getContractEvents({
    address: deployment.contract, abi: opidexAbi, eventName: 'EmailClaimed', fromBlock: 0n,
  })
  assert.ok(claims.length >= 3)
  for (const { transactionHash } of claims) {
    const { from, input } = await chain.getTransaction({ hash: transactionHash })
    for (const account of [casey, jordan, taylor]) {
      assert.notEqual(from.toLowerCase(), account.toLowerCase())
      assert.ok(!input.includes(account.slice(2).toLowerCase()))
    }
    assert.ok(!Buffer.from(input.slice(2), 'hex').toString('latin1').includes('example'))
  }
})

test('a second gateway on a used port fails without touching the first one', async () => {
  const { client, deployment } = localnet
  const { port } = new URL(deployment.arweaveUrl)
  await assert.rejects(startArlocal(Number(port), join(directory, 'arweave')), { message: /EADDRINUSE/ })
  assert.ok((await client.listReviews(northwind))[0]?.document)
})

test('stopping setup while it is still starting leaves no node behind', async () => {
  const [rpc, arweave, attestor] = [await freePort(), await freePort(), await freePort()]
  const setup = spawn(process.execPath, [fileURLToPath(new URL('./setup.ts', import.meta.url))], {
    env: { ...process.env, OPIDEX_RPC_PORT: `${rpc}`, OPIDEX_ARWEAVE_PORT: `${arweave}`, OPIDEX_ATTESTOR_PORT: `${attestor}` },
    stdio: 'ignore',
  })
  try {
    while (!(await isListening(rpc))) {
      assert.equal(setup.exitCode, null, 'setup exited before anvil started')
      await delay(20)
    }
    const exited = once(setup, 'exit')
    setup.kill('SIGTERM')
    await exited
    await delay(500)
    assert.deepEqual([await isListening(rpc), await isListening(arweave)], [false, false])
  } finally {
    setup.kill('SIGKILL')
    await rm(new URL(`../../.localnet/arweave-${arweave}`, import.meta.url), { recursive: true, force: true })
  }
})

async function isListening(port: number): Promise<boolean> {
  const socket = connect(port, '127.0.0.1')
  try {
    await once(socket, 'connect')
    return true
  } catch {
    return false
  } finally {
    socket.destroy()
  }
}
