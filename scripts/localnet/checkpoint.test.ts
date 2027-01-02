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
import { EmailProver } from '@opidex/email-proof'
import { loadProvingPoints } from '@opidex/email-proof/points'
import { entityIdFor, opidexAbi, OpidexClient, paymentKeyFor, ProofType } from '@opidex/protocol'
import { createPublicClient, http, type Address } from 'viem'
import { claimLocally } from './claim.ts'
import { startArlocal } from './processes.ts'
import { freePort, startLocalnet, type Localnet } from './stack.ts'

let localnet: Localnet
let directory: string
let prover: EmailProver
let casey: Address
let jordan: Address
const northwind = entityIdFor('mock', 'acct_mock_northwind')
const voltcart = entityIdFor('mock', 'acct_mock_voltcart')
const ALEX = 'alex@example.com'
const SAM = 'sam@example.com'
const ALEX_WORK = 'alex@work.example'
const complaint = { title: 'Never arrived', body: 'Paid the deposit. The crew did not show up — no refund offered.' }

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'opidex-localnet-'))
  localnet = await startLocalnet({
    rpcPort: 0, arweavePort: await freePort(), attestorPort: 0, mailPort: 0, arweaveDirectory: join(directory, 'arweave'),
  })
  const addresses = await localnet.client.localAddresses()
  casey = addresses[1]!
  jordan = addresses[2]!
  prover = await EmailProver.start(localnet.deployment.signingKeys, await loadProvingPoints())
})
after(async () => {
  await prover?.stop()
  await localnet?.stop()
  await rm(directory, { recursive: true, force: true })
})

const claim = (address: Address, email: string) =>
  claimLocally(localnet, address, email, (message, draft) => prover.prove(message, draft))

test('checkpoint: a profile that holds the email that paid reviews an entity with a mocked transaction ID', async () => {
  const { client, deployment } = localnet
  const submission = { address: casey, entityId: northwind, transactionId: 'pi_mock_northwind_001', payerEmail: ALEX, ...complaint }
  await assert.rejects(client.submitReview(submission), { message: 'Register a profile before submitting a review' })

  await client.registerProfile(casey, 'casey')
  // Knowing the transaction ID, and even the email, is not enough.
  await assert.rejects(client.submitReview({ ...submission, payerEmail: SAM }), { code: 'TRANSACTION_NOT_FOUND' })
  await assert.rejects(client.submitReview(submission), { message: 'Claim the email account that paid before submitting a review' })
  assert.deepEqual(await client.listReports(), [], 'a refused review must not report the payment')
  await claim(casey, ALEX)
  const { arweaveTxId } = await client.submitReview(submission)

  const [review, ...rest] = await client.listReviews(northwind)
  assert.equal(rest.length, 0)
  assert.ok(review)
  assert.equal(review.handle, 'casey')
  assert.equal(review.amount, 100000n)
  assert.equal(review.currency, 'USD')
  assert.equal(review.proofType, ProofType.MockTransaction)
  assert.equal(review.document?.title, complaint.title)
  assert.equal(review.document?.body, complaint.body)
  assert.equal((await client.getEntity(northwind))?.reviewCount, 1)
  assert.equal((await client.listReports()).length, 1, 'the review came with a report')

  const stored = await (await fetch(`${deployment.arweaveUrl}/${arweaveTxId}`)).text()
  assert.ok(stored.includes(complaint.title))
  const paymentKey = paymentKeyFor('mock', 'pi_mock_northwind_001').slice(2)
  for (const secret of ['pi_mock_northwind_001', paymentKey]) assert.ok(!stored.includes(secret))

  // Nothing about the review gives away the payment ID, the exact amount or the exact time.
  const paidAt = Date.parse(localnet.transactions.find(({ id }) => id === 'pi_mock_northwind_001')!.paidAt) / 1000
  assert.ok(review.paidWeek < paidAt && paidAt <= review.paidWeek + 7 * 86_400)
  const chain = createPublicClient({ transport: http(deployment.rpcUrl) })
  const events = await chain.getContractEvents({
    address: deployment.contract, abi: opidexAbi, eventName: 'ReviewSubmitted', fromBlock: 0n,
  })
  const { input } = await chain.getTransaction({ hash: events[0]!.transactionHash })
  const word = (value: number) => value.toString(16).padStart(64, '0')
  const visible = JSON.stringify([input, events], (_, value) => (typeof value === 'bigint' ? word(Number(value)) : value))
  for (const secret of [paymentKey, word(128000), word(Math.floor(paidAt))]) assert.ok(!visible.includes(secret))
})

test('the same transaction cannot back a second review from another profile', async () => {
  const { client } = localnet
  await client.registerProfile(jordan, 'jordan')
  await assert.rejects(
    client.submitReview({ address: jordan, entityId: northwind, transactionId: 'pi_mock_northwind_001', payerEmail: ALEX, ...complaint }),
    { message: 'This transaction already has a review' },
  )
})

test('unknown, pending, old and mismatched transactions are refused', async () => {
  const submit = (transactionId: string, entityId = northwind, payerEmail = ALEX) =>
    localnet.client.submitReview({ address: casey, entityId, transactionId, payerEmail, ...complaint })
  await assert.rejects(submit('pi_invented'), { code: 'TRANSACTION_NOT_FOUND' })
  await assert.rejects(submit('pi_mock_northwind_pending'), { code: 'TRANSACTION_NOT_SETTLED' })
  await assert.rejects(submit('pi_mock_voltcart_001', northwind, ALEX_WORK), { code: 'ENTITY_MISMATCH' })
  const brightline = entityIdFor('mock', 'acct_mock_brightline')
  await assert.rejects(submit('pi_mock_brightline_old', brightline), { message: 'Reviews of this payment are closed' })
})

test('two simultaneous first reviews of a business both succeed and open one profile', async () => {
  const { client } = localnet
  assert.equal(await client.getEntity(voltcart), null)
  await claim(jordan, ALEX_WORK)
  await claim(casey, SAM)
  await Promise.all([
    client.submitReview({ address: jordan, entityId: voltcart, transactionId: 'pi_mock_voltcart_001', payerEmail: ALEX_WORK, ...complaint }),
    client.submitReview({ address: casey, entityId: voltcart, transactionId: 'pi_mock_voltcart_002', payerEmail: SAM, ...complaint }),
  ])
  const entity = await client.getEntity(voltcart)
  assert.deepEqual([entity?.name, entity?.reviewCount], ['VoltCart Electronics', 2])
  assert.equal((await client.listEntities()).length, 3)
})

test('altered or stalled text is flagged without hiding other reviews', async (t) => {
  const { client, deployment, attestorUrl } = localnet
  await client.submitReview({ address: casey, entityId: northwind, transactionId: 'pi_mock_northwind_002', payerEmail: SAM, ...complaint })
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

test('two simultaneous reviews of one payment publish one, and the loser learns why', async (t) => {
  const { client } = localnet
  const brightline = entityIdFor('mock', 'acct_mock_brightline')
  const review = { address: casey, entityId: brightline, transactionId: 'pi_mock_brightline_001', payerEmail: ALEX, ...complaint }
  // Both pass the client's own checks. Holding one upload makes the order certain, because one address cannot send twice at once.
  let uploads = 0
  let finish = () => {}
  const finished = new Promise<void>((resolve) => { finish = resolve })
  const { fetch } = globalThis
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).endsWith('/v1/reviews') && ++uploads === 2) await finished
    return fetch(...args)
  })
  const results = await Promise.allSettled([1, 2].map(() => client.submitReview(review).finally(finish)))
  assert.equal(uploads, 2)
  const failures = results.filter((result) => result.status === 'rejected')
  assert.equal(failures.length, 1)
  assert.match(String(failures[0]?.reason), /PaymentAlreadyReviewed/)
  assert.equal((await client.listReviews(brightline)).length, 1)
})

test('a second gateway on a used port fails without touching the first one', async () => {
  const { client, deployment } = localnet
  const { port } = new URL(deployment.arweaveUrl)
  await assert.rejects(startArlocal(Number(port), join(directory, 'arweave')), { message: /EADDRINUSE/ })
  assert.ok((await client.listReviews(northwind))[0]?.document)
})

test('stopping setup while it is still starting leaves no node behind', async () => {
  const [rpc, arweave, attestor, mail] = [await freePort(), await freePort(), await freePort(), await freePort()]
  const setup = spawn(process.execPath, [fileURLToPath(new URL('./setup.ts', import.meta.url))], {
    env: {
      ...process.env,
      OPIDEX_RPC_PORT: `${rpc}`, OPIDEX_ARWEAVE_PORT: `${arweave}`, OPIDEX_ATTESTOR_PORT: `${attestor}`, OPIDEX_MAIL_PORT: `${mail}`,
    },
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
