import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { inspect } from 'node:util'
import { ChainRelay } from '@opidex/attestor'
import { EmailProofType, entityIdFor, OpidexClient, opidexAbi, ProofType } from '@opidex/protocol'
import { createPublicClient, http, type Address, type Hex } from 'viem'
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
  const addresses = await localnet.client.localAddresses()
  casey = addresses[1]!
  jordan = addresses[2]!
  taylor = addresses[3]!
})
after(async () => {
  await localnet?.stop()
  await rm(directory, { recursive: true, force: true })
})

test('checkpoint: a registered profile reviews an entity with a mocked transaction ID', async () => {
  const { client, deployment } = localnet
  const submission = { address: casey, entityId: northwind, transactionId: 'pi_mock_northwind_001', ...complaint }
  await assert.rejects(client.submitReview(submission), { message: 'Register a profile before submitting a review' })

  await client.registerProfile(casey, 'casey')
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

test('the same transaction cannot back a second review from another profile', async () => {
  const { client } = localnet
  await client.registerProfile(jordan, 'jordan')
  await assert.rejects(
    client.submitReview({ address: jordan, entityId: northwind, transactionId: 'pi_mock_northwind_001', ...complaint }),
    { message: 'This transaction already has a review' },
  )
})

test('unknown, pending and mismatched transactions are refused', async () => {
  const submit = (transactionId: string, entityId = northwind) =>
    localnet.client.submitReview({ address: jordan, entityId, transactionId, ...complaint })
  await assert.rejects(submit('pi_invented'), { code: 'TRANSACTION_NOT_FOUND' })
  await assert.rejects(submit('pi_mock_northwind_pending'), { code: 'TRANSACTION_NOT_SETTLED' })
  await assert.rejects(submit('pi_mock_voltcart_001'), { code: 'ENTITY_MISMATCH' })
})

test('two simultaneous first reviews of a business both succeed and open one profile', async () => {
  const { client } = localnet
  assert.equal(await client.getEntity(voltcart), null)
  await Promise.all([
    client.submitReview({ address: jordan, entityId: voltcart, transactionId: 'pi_mock_voltcart_001', ...complaint }),
    client.submitReview({ address: casey, entityId: voltcart, transactionId: 'pi_mock_voltcart_002', ...complaint }),
  ])
  const entity = await client.getEntity(voltcart)
  assert.deepEqual([entity?.name, entity?.reviewCount], ['VoltCart Electronics', 2])
  assert.equal((await client.listEntities()).length, 3)
})

test('altered or stalled text is flagged without hiding other reviews', async (t) => {
  const { client, deployment, attestorUrl } = localnet
  await client.submitReview({ address: casey, entityId: northwind, transactionId: 'pi_mock_northwind_002', ...complaint })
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

test('two profiles racing with one payment publish one review, and the loser learns why', async () => {
  const { client } = localnet
  const brightline = entityIdFor('mock', 'acct_mock_brightline')
  await client.registerProfile(taylor, 'taylor')
  const results = await Promise.allSettled(
    [jordan, taylor].map((address) =>
      client.submitReview({ address, entityId: brightline, transactionId: 'pi_mock_brightline_001', ...complaint }),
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

test('one profile holds several email accounts, found again from its wallet alone', async () => {
  const { client, deployment, attestorUrl } = localnet
  // This email account has no profile yet, so claiming it creates one.
  const work = await client.claimEmail(casey, 'alex@work.example', 'mock-alex-work')
  const { emailId: home } = await client.lookUpEmail('alex@example.com')
  const freshDevice = new OpidexClient(deployment, attestorUrl)
  assert.deepEqual((await freshDevice.listClaimedEmails(casey)).map(({ id }) => id), [home, work.id])
  assert.deepEqual(await freshDevice.listClaimedEmails(jordan), [])

  await client.publishEmailLink(casey, work.id)
  assert.equal((await client.getEmailProfile(work.id))?.claim?.publicOwner?.handle, 'casey')
  assert.equal((await client.getEmailProfile(home))?.claim?.publicOwner, null)
})

test('the mailbox decides: a new proof moves an email account to another profile', async () => {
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
    [casey, taylor].map((address) => client.claimEmail(address, 'hello@northwind.example', 'mock-northwind')),
  )
  const failures = results.filter((result) => result.status === 'rejected')
  // They can also run one after the other, in which case the second replaces the first.
  for (const { reason } of failures) assert.match(String(reason), /claimed in the meantime|did not record this claim/)
  const owners = await Promise.all([casey, taylor].map((address) => client.listClaimedEmails(address)))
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

test('a lost answer from the node is not a failure, and a real fault keeps the release key out of its error', async (t) => {
  const { client, deployment } = localnet
  let mode: 'lose answer' | 'refuse' = 'refuse'
  const node = createServer(async (request, response) => {
    const body = await text(request)
    const sending = body.includes('eth_sendTransaction')
    if (sending && mode === 'refuse') {
      const error = { code: -32603, message: `cannot process ${body}` }
      return response.end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(body).id, error }))
    }
    const answer = await fetch(deployment.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    if (sending) return response.writeHead(400).end()
    response.end(await answer.text())
  }).listen(0, '127.0.0.1')
  await once(node, 'listening')
  t.after(() => { node.closeAllConnections(); node.close() })
  const relayAddress = (await client.localAddresses())[9]!
  const relay = new ChainRelay(`http://127.0.0.1:${(node.address() as AddressInfo).port}`, deployment.contract, relayAddress)

  // Capture what the client sends for a release, then pass it to the relay behind the faulty node.
  const { id } = await client.claimEmail(casey, 'alex@example.com', 'mock-alex')
  let release: { ownerHash: Hex; releaseKey: Hex } | undefined
  const recorder = createServer(async (request, response) => {
    release = JSON.parse(await text(request))
    response.end('{}')
  }).listen(0, '127.0.0.1')
  await once(recorder, 'listening')
  t.after(() => { recorder.closeAllConnections(); recorder.close() })
  const recording = new OpidexClient(deployment, `http://127.0.0.1:${(recorder.address() as AddressInfo).port}`)
  await assert.rejects(recording.releaseEmail(casey, id), { message: 'The relay did not release this email' })
  const { ownerHash, releaseKey } = release!

  await assert.rejects(relay.release(id, ownerHash, releaseKey), (error: Error) => {
    assert.match(error.message, /^Relay failed: /)
    assert.ok(!inspect(error).includes(releaseKey.slice(2)))
    return true
  })
  assert.ok((await client.getEmailProfile(id))?.claim)
  mode = 'lose answer'
  await relay.release(id, ownerHash, releaseKey)
  assert.equal((await client.getEmailProfile(id))?.claim, null)
})

test('a one-sided review creates an unclaimed profile, and claiming the profile keeps its reviews', async () => {
  const { client, deployment } = localnet
  const sam = 'sam@example.com'
  const review = { address: casey, email: sam, ...complaint }
  await assert.rejects(client.submitEmailReview({ ...review, transactionId: 'pi_mock_northwind_001' }), {
    code: 'ENTITY_MISMATCH',
  })
  await assert.rejects(client.submitEmailReview({ ...review, title: '   ', transactionId: 'pi_mock_sam_001' }), {
    message: 'Review title is required',
  })
  assert.equal((await client.lookUpEmail(sam)).profile, null, 'a refused review must not create a profile')

  const { arweaveTxId } = await client.submitEmailReview({ ...review, transactionId: 'pi_mock_sam_001' })
  const { emailId, profile } = await client.lookUpEmail(sam)
  assert.deepEqual([profile?.claim, profile?.reviewCount], [null, 1])
  const stored = await (await fetch(`${deployment.arweaveUrl}/${arweaveTxId}`)).text()
  assert.ok(!stored.includes('sam'))

  const claimed = await client.claimEmail(taylor, sam, 'mock-sam')
  assert.deepEqual([claimed.id, claimed.reviewCount], [emailId, 1])
  // The payment names a tagged spelling of the same email. The review lands on the claimed profile.
  await client.submitEmailReview({ ...review, address: jordan, transactionId: 'pi_mock_sam_002' })
  assert.deepEqual((await client.listReviews(emailId)).map(({ handle }) => handle), ['casey', 'jordan'])

  // Of three claimed emails, only the two published ones are shown as belonging together.
  const work = await client.claimEmail(taylor, 'alex@work.example', 'mock-alex-work')
  await client.claimEmail(taylor, 'hello@northwind.example', 'mock-northwind')
  await client.publishEmailLink(taylor, emailId)
  await client.publishEmailLink(taylor, work.id)
  const shown = (await client.listPublicEmails(taylor)).map(({ id, reviewCount }) => [id, reviewCount])
  assert.deepEqual(shown.sort(), [[emailId, 2], [work.id, 0]].sort())

  await client.releaseEmail(taylor, emailId)
  const released = await client.getEmailProfile(emailId)
  assert.deepEqual([released?.claim, released?.reviewCount], [null, 2])
})

test('relay transactions show neither the people nor the emails involved', async () => {
  const { deployment } = localnet
  const chain = createPublicClient({ transport: http(deployment.rpcUrl) })
  const claims = await chain.getContractEvents({
    address: deployment.contract, abi: opidexAbi, eventName: 'EmailClaimed', fromBlock: 0n,
  })
  assert.ok(claims.length >= 3)
  for (const { transactionHash } of claims) {
    const { from, input } = await chain.getTransaction({ hash: transactionHash })
    for (const address of [casey, jordan, taylor]) {
      assert.notEqual(from.toLowerCase(), address.toLowerCase())
      assert.ok(!input.includes(address.slice(2).toLowerCase()))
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
